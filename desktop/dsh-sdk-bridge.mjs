// Persistent DSH Agent session over the DSH SDK stdio JSON-RPC protocol.
// One long-lived DSH runtime process and one persistent sessionId serve all
// MOSS requests; events feed the local /console viewer.

import { promisify } from 'node:util';
import { spawn, spawnSync, execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createDshSdkSession(options = {}) {
  const { getConfig = () => ({}), defaultCwd = process.cwd(), onState = () => {} } = options;
  let child = null;
  let initialized = false;
  let initPromise = null;
  let nextId = 1;
  let pendingInit = null;
  let pendingQuery = null;
  let current = null;
  let busy = false;
  let buffer = '';
  let sessionId = '';
  let recoveryTimer = null;
  let recoveryAttempt = 0;
  let probeStarted = false;
  let probeTimer;
  let generation = 0;
  let resolving;
  let attempt;
  let lastProbeAt = 0;
  let recovering = false;
  let lastText = '';
  let lastThinking = '';
  const log = [];
  const state = {
    status: 'idle',
    task: '',
    sessionId: '',
    model: '',
    provider: '',
    modelMode: 'follow',
    modelSource: '',
    followedSession: '',
    upstreamProvider: '',
    upstreamModel: '',
    reasoningEffort: '',
    startedAt: 0,
    log,
    lastText: '',
    lastThinking: '',
    error: '',
    probeAt: 0,
    recoveryAttempt: 0,
    recovering: false,
  };

  function normalizeMode(value) {
    const mode = String(value || 'follow').toLowerCase();
    if (mode === 'voice') return 'voice';
    return (mode === 'custom' || mode === 'fixed' || mode === 'manual') ? 'custom' : 'follow';
  }

  // Resolve the SDK provider/model pair. In follow mode read the latest
  // interactive DSH desktop session and use its current provider/model/effort.
  async function resolveModel(config = cfg()) {
    const mode = normalizeMode(config.modelMode);
    const sdkProvider = String(config.provider || 'magpie');
    const fallbackModel = String(config.model || 'wb2api/cn:deepseek-v4.1-flash');
    const fallbackEffort = String(config.reasoningEffort || 'high');
    if (mode === 'voice') {
      const sdkModel = config.voiceModel || 'wb2api/cn:deepseek-v4.1-flash';
      const provider = config.voiceProvider || sdkProvider;
      return { mode, source: mode, sdkProvider: provider, sdkModel, effort: config.voiceEffort || 'low',
        upstreamProvider: provider, upstreamModel: sdkModel, followedSession: '' };
    }
    if (mode !== 'follow') {
      return {
        mode, source: 'custom', sdkProvider, sdkModel: fallbackModel, effort: fallbackEffort,
        upstreamProvider: sdkProvider, upstreamModel: fallbackModel, followedSession: '',
      };
    }
    try {
      const script = path.join(__dirname, 'read-dsh-current-model.mjs');
      // Use the current runtime executable; when packaged this is the bundled runtime\node.exe.
      const nodePath = String(config.modelResolverRuntime || process.execPath);
      const result = await promisify(execFile)(nodePath, [script], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
      const line = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
      const info = JSON.parse(line);
      if (!info.ok) throw new Error(info.error || 'resolver failed');
      const upstreamProvider = String(info.provider || '');
      const upstreamModel = String(info.model || '');
      if (!upstreamModel) throw new Error('empty model');
      const sdkModel = upstreamModel.startsWith(upstreamProvider + '/') ? upstreamModel : `${upstreamProvider}/${upstreamModel}`;
      return {
        mode: 'follow', source: 'follow', sdkProvider, sdkModel,
        effort: String(info.reasoningEffort || fallbackEffort),
        upstreamProvider, upstreamModel, followedSession: String(info.sessionId || ''),
      };
    } catch (err) {
      return {
        mode: 'follow', source: 'fallback', sdkProvider, sdkModel: fallbackModel, effort: fallbackEffort,
        upstreamProvider: '', upstreamModel: fallbackModel, followedSession: '',
        error: String(err && err.message || err),
      };
    }
  }

  async function describeModel() {
    const config = cfg();
    const r = await resolveModel(config);
    return {
      ok: true,
      mode: r.mode,
      source: r.source,
      sdkProvider: r.sdkProvider,
      sdkModel: r.sdkModel,
      effort: r.effort,
      upstreamProvider: r.upstreamProvider,
      upstreamModel: r.upstreamModel,
      followedSession: r.followedSession,
      effortOverride: String(config.reasoningEffort || ''),
      error: r.error || '',
    };
  }

  function emit() {
    state.sessionId = sessionId;
    state.lastText = lastText;
    state.lastThinking = lastThinking;
    state.log = log.slice(-80);
    state.probeAt = lastProbeAt;
    state.recoveryAttempt = recoveryAttempt;
    state.recovering = recovering;
    try { onState(getState()); } catch {}
  }

  function getState() {
    return { ...state, log: log.slice(-80) };
  }

  function addLog(kind, text, extra) {
    const entry = { t: Date.now(), kind, text: String(text == null ? '' : text).slice(0, 1200) };
    if (extra) Object.assign(entry, extra);
    log.push(entry);
    if (log.length > 120) log.splice(0, log.length - 120);
    emit();
  }

  function cfg() {
    return getConfig() || {};
  }

  function quote(value) {
    return '"' + String(value).replace(/"/g, '') + '"';
  }

  function send(obj) {
    if (!child || child.killed || !child.stdin) throw new Error('DSH session process is not running');
    child.stdin.write(JSON.stringify(obj) + '\n', 'utf8');
  }

  function killTree(sync = true) {
    const c = child;
    if (!c) return;
    const args = ['/pid', String(c.pid), '/t', '/f'];
    try {
      if (sync) spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 3000 });
      else {
        const killer = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' });
        killer.once('error', () => c.kill());
        killer.once('exit', code => { if (code) c.kill(); });
        return;
      }
    } catch {}
    try { c.kill(); } catch {}
  }

  function extractAssistantText(message) {
    if (!message || !Array.isArray(message.content)) return { text: '', thinking: '' };
    const texts = [];
    const thinks = [];
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      if (block.type === 'reasoning' && typeof block.text === 'string') thinks.push(block.text);
    }
    return { text: texts.join('\n').trim(), thinking: thinks.join('\n').trim() };
  }

  function handleEvent(params) {
    const sid = params && params.sessionId;
    if (sessionId && sid && sid !== sessionId) return;
    const ev = params && params.event || {};
    const type = String(ev.type || '');
    const data = ev.data || {};
    if (type === 'assistant/message') {
      const { text, thinking } = extractAssistantText(data.message);
      if (text) { lastText = text; addLog('assistant', text); }
      if (thinking) { lastThinking = thinking.slice(0, 2000); addLog('thinking', thinking); }
      return;
    }
    if (type === 'turn/start' || type === 'step/start' || type === 'step/end' || type === 'turn/end') {
      addLog(type, JSON.stringify(data).slice(0, 300));
      return;
    }
    if (type.includes('tool')) {
      // Tool event names differ across DSH versions; keep a readable generic trace.
      const name = data.toolName || data.name || data.tool && data.tool.name || '';
      const summary = name ? `${name} ${JSON.stringify(data.args || data.input || data).slice(0, 700)}` : JSON.stringify(data).slice(0, 700);
      addLog('tool', summary);
      return;
    }
    if (type === 'session/title' || type === 'user/message' || type === 'agent/inbox/spliced') return;
    if (type) addLog(type, JSON.stringify(data).slice(0, 500));
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.id !== undefined && msg.method) {
      // Server-to-host request (should normally not occur because approvalRequests=false).
      if (msg.method === 'user-question/ask') {
        try { send({ jsonrpc: '2.0', id: msg.id, result: { cancelled: true } }); } catch {}
      } else if (msg.method === 'approval/request') {
        try { send({ jsonrpc: '2.0', id: msg.id, result: { outcome: cfg().autoApprove === true ? 'allowed-once' : 'rejected' } }); } catch {}
      } else {
        try { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not available' } }); } catch {}
      }
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      if (pendingInit && msg.id === pendingInit.id) {
        const p = pendingInit;
        pendingInit = null;
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else {
          initialized = true;
          state.status = 'idle';
          state.error = '';
          recovering = false;
          recoveryAttempt = 0;
          emit();
          p.resolve(msg.result);
        }
        return;
      }
      if (pendingQuery && msg.id === pendingQuery.id) {
        const p = pendingQuery;
        pendingQuery = null;
        if (msg.error && current) {
          current.error = msg.error.message || 'DSH_QUERY_FAILED';
          finishCurrent(false);
        } else {
          // Enqueue receipt accepted; keep waiting for session.status idle.
          if (current) current.receipt = msg.result;
        }
        return;
      }
    }
    if (msg.method === 'session.event') { handleEvent(msg.params || {}); return; }
    if (msg.method === 'session.status') {
      const p = msg.params || {};
      if (sessionId && p.sessionId && p.sessionId !== sessionId) return;
      if (p.status === 'running') {
        if (current) current.sawRunning = true;
        state.status = 'running';
        emit();
      } else if (p.status === 'idle') {
        state.status = 'idle';
        addLog('idle', 'DSH 会话空闲');
        if (current && current.sawRunning) finishCurrent(true);
        else emit();
      }
      return;
    }
    if (msg.method === 'session.query.completed') {
      const p = msg.params || {};
      if (current && p.finalResponse && typeof p.finalResponse === 'string') {
        lastText = p.finalResponse;
        finishCurrent(true);
      }
    }
  }

  function finishCurrent(ok) {
    if (!current) return;
    const cur = current;
    current = null;
    busy = false;
    if (pendingQuery) { pendingQuery = null; }
    if (cur.timer) clearTimeout(cur.timer);
    state.status = 'idle';
    if (ok) {
      const reply = (lastText || '').trim();
      cur.resolve({
        ok: true,
        reply,
        session_id: sessionId,
        elapsed_ms: Date.now() - cur.startedAt,
      });
    } else {
      cur.resolve({ ok: false, error: cur.error || 'DSH_NO_FINAL', session_id: sessionId, elapsed_ms: Date.now() - cur.startedAt });
    }
    emit();
  }

  async function startProcess(epoch) {
    if (child && child.exitCode === null) {
      if (initialized) return Promise.resolve();
      if (initPromise) return initPromise;
      return Promise.reject(new Error('DSH_INITIALIZATION_STALE'));
    }
    const config = cfg();
    if (config.enabled === false || !config.command) {
      return Promise.reject(new Error('DSH_NOT_CONFIGURED'));
    }
    const profile = String(config.profile || 'moss-dsh-sdk');
    const cwd = path.resolve(config.cwd || defaultCwd);
    const commandLine = `${quote(config.command)} --profile ${quote(profile)}`;
    buffer = '';
    initialized = false;
    sessionId = `moss-voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    state.status = 'starting';
    state.error = '';
    state.sessionId = sessionId;
    const resolved = await resolveModel(config);
    if (epoch !== generation) throw Error('DSH_RESET');
    state.modelMode = resolved.mode;
    state.modelSource = resolved.source;
    state.followedSession = resolved.followedSession || '';
    state.upstreamProvider = resolved.upstreamProvider || '';
    state.upstreamModel = resolved.upstreamModel || '';
    state.model = resolved.sdkModel;
    state.provider = resolved.sdkProvider;
    state.reasoningEffort = resolved.effort;
    lastText = '';
    lastThinking = '';
    log.length = 0;
    if (resolved.mode === 'follow') {
      addLog('model', resolved.source === 'follow'
        ? `跟随当前 DSH 会话模型：${resolved.upstreamProvider}/${resolved.upstreamModel}（effort=${resolved.effort}，会话 ${resolved.followedSession}）`
        : `跟随当前 DSH 会话模型失败，回退到 ${resolved.sdkModel}（${resolved.error || ''}）`);
    } else {
      addLog('model', `使用${resolved.mode === 'voice' ? '语音快模' : '单独配置模型'}：${resolved.sdkProvider} / ${resolved.sdkModel}（effort=${resolved.effort}）`);
    }
    addLog('session', '启动常驻 DSH 会话进程');
    child = spawn(commandLine, [], {
      shell: true, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, MOSS_DSH_SESSION: sessionId },
    });
    const proc = child;
    proc.stdin.on('error', () => { if (child === proc) proc.kill(); });
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      if (child !== proc) return;
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try { handleMessage(JSON.parse(line)); } catch (err) { /* non-JSON diagnostics */ }
      }
    });
    proc.stderr.on('data', (chunk) => {
      const s = String(chunk || '').trim();
      if (s && s.includes('[mcp-bridge]')) addLog('mcp', s.slice(0, 300));
    });
    proc.on('error', (err) => {
      if (child !== proc) return;
      state.error = String(err.message || err);
      addLog('error', state.error);
      if (pendingInit) { const p = pendingInit; pendingInit = null; p.reject(err); }
      if (current) { current.error = 'DSH_SPAWN_FAILED: ' + state.error; finishCurrent(false); }
    });
    proc.on('exit', (code, signal) => {
      if (child !== proc) return;
      child = null;
      sessionId = '';
      initialized = false;
      initPromise = null;
      if (current) { current.error = `DSH_EXITED:${code ?? ''}:${signal ?? ''}`; finishCurrent(false); }
      if (pendingInit) { const p = pendingInit; pendingInit = null; p.reject(new Error('DSH_EXITED')); }
      scheduleRecovery();
    });

    const initParams = {
      cwd,
      provider: resolved.sdkProvider,
      model: resolved.sdkModel,
      reasoningEffort: resolved.effort,
      maxTokens: Number(config.maxTokens) || 8192,
      approvalRequests: false,
    };
    const startupTimeoutMs = Math.max(1000, Number(config.startupTimeoutMs) || 15000);
    let startupTimer;
    const timeout = new Promise((_, reject) => {
      startupTimer = setTimeout(() => reject(new Error('DSH_INITIALIZATION_TIMEOUT')), startupTimeoutMs);
    });
    const initialize = new Promise((resolve, reject) => {
      pendingInit = { id: nextId++, resolve, reject, proc };
      try { send({ jsonrpc: '2.0', id: pendingInit.id, method: 'initialize', params: initParams }); }
      catch (err) { pendingInit = null; reject(err); }
    });
    let startupPromise;
    startupPromise = Promise.race([initialize, timeout]).catch((err) => {
      if (pendingInit?.proc === proc) pendingInit = null;
      if (child === proc) { initialized = false; killTree(false); child = null; }
      throw err;
    }).finally(() => {
      clearTimeout(startupTimer);
      if (initPromise === startupPromise) initPromise = null;
    });
    initPromise = startupPromise;
    return initPromise;
  }

  async function ensureProcess() {
    if (child && initialized) return;
    if (initPromise) return initPromise;
    if (!resolving) {
      const epoch = generation;
      resolving = startProcess(epoch).finally(() => { if (epoch === generation) resolving = null; });
    }
    return resolving;
  }

  function scheduleRecovery() {
    const config = cfg();
    if (!probeStarted || config.enabled === false || !config.command || recoveryTimer || busy) return;
    const delayMs = Math.min(30000, 1000 * (2 ** Math.min(recoveryAttempt, 5)));
    recoveryAttempt += 1;
    recovering = true;
    state.status = 'recovering';
    state.error = state.error || 'DSH_RUNTIME_UNAVAILABLE';
    addLog('probe', `DSH 运行时恢复将在 ${Math.round(delayMs / 1000)} 秒后重试`);
    const epoch = generation;
    recoveryTimer = setTimeout(async () => {
      recoveryTimer = null;
      lastProbeAt = Date.now();
      try {
        await ensureProcess();
        if (epoch !== generation || busy) return;
        recoveryAttempt = 0;
        recovering = false;
        state.status = 'idle';
        state.error = '';
        addLog('probe', 'DSH 运行时已恢复');
      } catch (err) {
        if (epoch !== generation) return;
        state.error = String(err && err.message || err);
        recovering = false;
        addLog('probe', `DSH 恢复失败：${state.error}`);
        scheduleRecovery();
      }
    }, delayMs);
    recoveryTimer.unref?.();
    emit();
  }

  function startProbe() {
    if (probeStarted) return;
    probeStarted = true;
    const intervalMs = Math.max(2000, Number(cfg().probeIntervalMs) || 5000);
    const warm = () => ensureProcess().catch(() => scheduleRecovery());
    if (cfg().enabled !== false && cfg().command) warm();
    probeTimer = setInterval(() => {
      lastProbeAt = Date.now();
      const config = cfg();
      if (config.enabled === false || !config.command) {
        state.status = 'idle';
        recovering = false;
        emit();
        return;
      }
      if (child && child.exitCode === null && initialized) {
        if (!busy && recoveryAttempt) recoveryAttempt = 0;
        emit();
        return;
      }
      if (!busy && !resolving) scheduleRecovery();
    }, intervalMs);
    probeTimer.unref?.();
  }

  async function ask(args) {
    const config = cfg();
    if (config.enabled === false || !config.command) return { ok: false, error: 'DSH_NOT_CONFIGURED' };
    const objective = String(args && args.objective || '').trim();
    if (!objective) return { ok: false, error: 'EMPTY_OBJECTIVE' };
    if (busy) return { ok: false, error: 'DSH_BUSY' };
    const token = {};
    const interrupted = new Promise(resolve => { token.cancel = resolve; });
    attempt = token;
    busy = true;
    const startedAt = Date.now();
    state.task = objective;
    state.startedAt = startedAt;
    state.error = '';
    lastText = '';
    lastThinking = '';
    addLog('task', objective);
    try {
      await Promise.race([ensureProcess(), interrupted]);
    } catch (err) {
      if (token !== attempt) return { ok: false, stopped: true, error: 'DSH_STOPPED' };
      busy = false;
      state.status = 'error';
      state.error = String(err.message || err);
      addLog('error', state.error);
      emit();
      return { ok: false, error: 'DSH_INIT_FAILED: ' + state.error, elapsed_ms: Date.now() - startedAt };
    }
    if (token !== attempt) return { ok: false, stopped: true, error: 'DSH_STOPPED' };
    if (!current) {
      const desktopPath = path.resolve(config.desktopPath || path.join(os.homedir(), 'Desktop'));
      const taskText = `环境提示：Windows 当前用户的桌面文件夹路径是 ${desktopPath}。需要保存到桌面的文件，可以在保存对话框的文件名输入框直接填写完整路径，不要靠拖动文件或逐个目录导航。请用电脑 GUI 工具实际执行并验证结果。\n\n用户任务：${objective}`;
      current = {
        resolve: null,
        reject: null,
        startedAt,
        sawRunning: false,
        receipt: null,
        error: '',
        timer: null,
      };
      const promise = new Promise((resolve) => { current.resolve = resolve; current.reject = resolve; });
      const timeoutMs = Math.max(10000, Number(config.timeoutMs) || 420000);
      current.timer = setTimeout(() => {
        if (!current) return;
        current.error = 'DSH_TIMEOUT';
        addLog('error', 'DSH 会话超时，进程将被重置');
        killTree(false);
        child = null;
        initialized = false;
        finishCurrent(false);
      }, timeoutMs);
      try {
        const id = nextId++;
        pendingQuery = { id };
        send({
          jsonrpc: '2.0', id, method: 'session/query',
          params: { sessionId, contentBlocks: [{ type: 'text', text: taskText }] },
        });
      } catch (err) {
        current.error = 'DSH_QUERY_FAILED: ' + String(err.message || err);
        finishCurrent(false);
      }
      return promise;
    }
    busy = false;
    return { ok: false, error: 'DSH_INTERNAL_STATE' };
  }

  // True only when there is an active turn / busy session. An idle persistent
  // session stays alive so context survives stray stop commands.
  function stop() {
    if (!current && !busy) return false;
    attempt?.cancel();
    attempt = null;
    if (!current) {
      busy = false;
      addLog('stop', '已取消等待初始化的任务');
      return true;
    }
    if (current) {
      current.error = 'DSH_STOPPED';
      if (current.timer) { clearTimeout(current.timer); current.timer = null; }
      // finishCurrent resolves with ok=false and error DSH_STOPPED
      const cur = current;
      current = null;
      busy = false;
      if (pendingQuery) pendingQuery = null;
      state.status = 'idle';
      addLog('stop', '用户急停');
      killTree(false);
      child = null;
      initialized = false;
      initPromise = null;
      cur.resolve({ ok: false, error: 'DSH_STOPPED', stopped: true, session_id: sessionId, elapsed_ms: Date.now() - cur.startedAt });
      emit();
      return true;
    }
    return false;
  }

  // Force-drop even an idle SDK process (used after model settings change).
  function reset() {
    const had = !!child;
    generation++;
    clearTimeout(recoveryTimer);
    recoveryTimer = null;
    recovering = false;
    recoveryAttempt = 0;
    resolving = null;
    attempt?.cancel();
    attempt = null;
    busy = false;
    pendingInit?.reject(Error('DSH_RESET'));
    pendingInit = null;
    if (child) killTree(true);
    child = null;
    initialized = false;
    initPromise = null;
    if (current) { current.error = 'DSH_STOPPED'; const cur = current; current = null; busy = false; if (cur.timer) clearTimeout(cur.timer); if (pendingQuery) pendingQuery = null; cur.resolve({ ok: false, error: 'DSH_STOPPED', stopped: true, session_id: sessionId, elapsed_ms: Date.now() - cur.startedAt }); }
    sessionId = '';
    if (had) { state.status = 'idle'; addLog('session', '常驻 DSH 会话已重置（下次任务按新配置启动）'); emit(); }
    return had;
  }

  function shutdown() {
    probeStarted = false;
    clearInterval(probeTimer);
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = null;
    reset();
  }

  return {
    ask,
    stop,
    reset,
    shutdown,
    isBusy: () => busy,
    acceptsTool: id => !!current && id === sessionId && initialized,
    getState,
    describeModel,
    startProbe,
    prewarm: () => ensureProcess().catch(() => scheduleRecovery()),
  };
}
