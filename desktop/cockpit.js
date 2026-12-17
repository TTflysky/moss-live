/* MOSS PC 驾驶舱前端（原生 JS，无外部依赖） */
(() => {
  'use strict';
  const token = new URLSearchParams(location.search).get('token') || '';
  const $ = (id) => document.getElementById(id);
  const api = (path, opts = {}) => fetch(path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token), {
    cache: 'no-store',
    ...opts,
    headers: { Authorization: 'Bearer ' + token, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  });

  const KIND_LABEL = {
    task: '任务', assistant: '回复', thinking: '思考', tool: '工具', model: '模型', session: '会话',
    mcp: 'MCP', idle: '空闲', stop: '急停', error: '错误', user: '用户',
    'step/start': '步骤', 'step/end': '步骤', 'turn/start': '回合', 'turn/end': '回合',
    'user/message': '用户', 'system/message': '系统', 'agent/inbox/spliced': '队列',
  };
  const STATUS = {
    idle: ['空闲', '待命'], starting: ['启动中', '启动中'], running: ['执行中', '执行中'], error: ['出错', '异常'], stopped: ['已停止', '已急停'],
  };
  let lastState = null;
  let modelInfo = null;
  let modelConfig = null;
  let selectedMode = 'follow';
  let traceFilter = 'all';
  let logsSig = '';
  let lastRenderedLogs = [];
  let screenBusy = false;
  let screenTimer = null;
  let screenRequestId = 0;
  let toastTimer = null;
  let runningStartedAt = 0;
  let frozenElapsed = 0;
  let wasRunning = false;

  function toast(message, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = message;
    t.classList.toggle('err', !!isError);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }
  function shortSession(id) {
    return id ? String(id).slice(0, 18) + (String(id).length > 18 ? '…' : '') : '—';
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }
  function fmtTime(ms) {
    try { return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false }); } catch { return ''; }
  }
  function modelDisplay() {
    if (!modelInfo) return { main: '读取中…', provider: '—', meta: '读取当前 DSH 桌面会话模型…', mode: selectedMode };
    if (selectedMode === 'custom') {
      const model = ($('in-model') && $('in-model').value.trim()) || (modelConfig && modelConfig.model) || modelInfo.sdkModel || '—';
      const provider = ($('in-provider') && $('in-provider').value.trim()) || (modelConfig && modelConfig.provider) || modelInfo.sdkProvider || '—';
      const effort = ($('in-effort') && $('in-effort').value) || modelInfo.effort || '—';
      return { main: model, provider, meta: `单独配置 · 推理强度 ${effort} · 应用后重置空闲会话，下次任务生效`, mode: 'custom' };
    }
    // follow mode
    const p = modelInfo.upstreamProvider || '';
    const m = modelInfo.upstreamModel || modelInfo.sdkModel || '—';
    if (modelInfo.source === 'follow') {
      return {
        main: m, provider: p || '当前会话',
        meta: `follow · 推理强度 ${modelInfo.effort || '—'} · 当前桌面会话 ${shortSession(modelInfo.followedSession) || '—'} · SDK 路由 ${modelInfo.sdkProvider}/${modelInfo.sdkModel}`,
        mode: 'follow',
      };
    }
    return {
      main: m, provider: p || 'fallback',
      meta: `follow 回退：未读到当前桌面会话模型${modelInfo.error ? '（' + modelInfo.error + '）' : ''} · 使用 ${modelInfo.sdkProvider}/${modelInfo.sdkModel}`,
      mode: 'follow', warn: true,
    };
  }

  function paintModelCard() {
    const d = modelDisplay();
    const badge = $('mode-badge');
    if (badge) { badge.textContent = d.mode === 'custom' ? '单独配置' : '跟随当前会话'; badge.classList.toggle('custom', d.mode === 'custom'); }
    if ($('mc-model')) $('mc-model').textContent = d.main;
    if ($('mc-provider')) $('mc-provider').textContent = d.provider;
    if ($('mc-meta')) $('mc-meta').textContent = d.meta;
    if ($('model-main')) $('model-main').textContent = d.main;
    if ($('model-sub')) $('model-sub').textContent = d.mode === 'custom' ? ('单独配置 · ' + d.provider + ' · ' + d.meta) : (d.provider + ' · ' + d.meta);
    const note = $('follow-note');
    if (note) {
      note.classList.toggle('warn', !!d.warn);
      note.textContent = d.warn
        ? ('当前未能读取 DSH 桌面会话模型，已回退到 ' + modelInfo.sdkModel + '；请确认 DSH 桌面会话处于打开状态。')
        : (d.mode === 'custom'
          ? '单独指定 SDK 网关 Provider 与模型 ID；应用时会重置空闲的常驻会话，下一次 MOSS 任务使用新模型。'
          : '自动跟随你在 DSH 桌面端当前会话里选择的模型与推理强度；桌面端换模型后，下一次任务自动生效。不再默认消耗 M4。');
    }
    document.querySelectorAll('#model-mode .seg-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.mode === selectedMode));
    if ($('custom-form')) $('custom-form').hidden = selectedMode !== 'custom';
  }

  function applyModelConfigUI(cfg, resolved) {
    modelConfig = cfg || modelConfig;
    if (resolved) modelInfo = resolved;
    if (modelConfig) {
      if (!$('in-provider').value) $('in-provider').value = modelConfig.provider || 'magpie';
      if (!$('in-model').value) $('in-model').value = modelConfig.model || '';
      if (!$('in-effort').value) $('in-effort').value = modelConfig.reasoningEffort || 'high';
      if ($('in-effort') && modelConfig.reasoningEffort) $('in-effort').value = modelConfig.reasoningEffort;
    }
    paintModelCard();
  }

  async function loadModelConfig() {
    try {
      const r = await api('/config/model');
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '读取失败');
      modelConfig = data.config;
      modelInfo = data.resolved;
      selectedMode = data.config.modelMode === 'custom' ? 'custom' : 'follow';
      $('in-provider').value = data.config.provider || 'magpie';
      $('in-model').value = data.config.model || '';
      $('in-effort').value = data.config.reasoningEffort || 'high';
      paintModelCard();
    } catch (err) {
      toast('读取模型配置失败：' + err.message, true);
    }
  }

  async function applyModel() {
    const btn = $('btn-apply-model');
    const payload = {
      modelMode: selectedMode,
      provider: ($('in-provider').value || '').trim(),
      model: ($('in-model').value || '').trim(),
      reasoningEffort: $('in-effort').value || 'high',
    };
    if (selectedMode === 'custom' && !payload.model) { toast('单独配置需要填写模型 ID', true); return; }
    btn.disabled = true;
    try {
      const r = await api('/config/model', { method: 'POST', body: JSON.stringify(payload) });
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '应用失败');
      modelConfig = data.config;
      modelInfo = data.resolved;
      selectedMode = data.config.modelMode === 'custom' ? 'custom' : 'follow';
      $('in-provider').value = data.config.provider || 'magpie';
      $('in-model').value = data.config.model || '';
      $('in-effort').value = data.config.reasoningEffort || 'high';
      paintModelCard();
      toast(selectedMode === 'follow'
        ? '已切回跟随当前会话：' + (modelInfo.upstreamProvider ? modelInfo.upstreamProvider + ' / ' : '') + (modelInfo.upstreamModel || modelInfo.sdkModel)
        : '已单独配置模型：' + modelInfo.sdkModel);
      frozenElapsed = 0; lastState = null; poll();
    } catch (err) {
      toast('应用失败：' + err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  function renderLogs(logs) {
    const box = $('trace-list');
    if (!box) return;
    const visible = logs.filter((e) => {
      if (traceFilter === 'all') return true;
      if (traceFilter === 'assistant') return e.kind === 'assistant';
      return e.kind === traceFilter;
    });
    $('trace-count').textContent = String(visible.length);
    if (!visible.length) {
      box.innerHTML = '<div class="empty-state">' + (traceFilter === 'all' ? '等待 DSH 会话事件…' : '这个分类下暂时没有事件') + '</div>';
      return;
    }
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    const frag = document.createDocumentFragment();
    for (const e of visible) {
      const row = document.createElement('div');
      row.className = 'entry ' + String(e.kind || 'event').replace(/[^a-z0-9_-]/gi, '');
      const t = document.createElement('span'); t.className = 't'; t.textContent = fmtTime(e.t);
      const k = document.createElement('span'); k.className = 'kind'; k.textContent = KIND_LABEL[e.kind] || e.kind || '事件';
      const tx = document.createElement('span'); tx.className = 'tx'; tx.textContent = e.text || '';
      row.append(t, k, tx);
      frag.append(row);
    }
    box.innerHTML = '';
    box.append(frag);
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  function renderElapsed(st) {
    const running = st.status === 'running' || st.status === 'starting';
    if (running) {
      if (st.startedAt) runningStartedAt = st.startedAt;
      wasRunning = true;
      const sec = (Date.now() - (runningStartedAt || Date.now())) / 1000;
      $('elapsed-main').textContent = fmtClock(sec);
      $('elapsed-sub').textContent = '开始于 ' + fmtTime(runningStartedAt || Date.now());
    } else if (wasRunning) {
      if (runningStartedAt) frozenElapsed = (Date.now() - runningStartedAt) / 1000;
      wasRunning = false;
      $('elapsed-main').textContent = fmtClock(frozenElapsed);
      $('elapsed-sub').textContent = st.status === 'error' ? '任务异常结束' : (st.status === 'stopped' ? '任务已急停' : '本次任务已结束');
    } else if (!st.task) {
      $('elapsed-main').textContent = '00:00';
      $('elapsed-sub').textContent = '还没有收到 MOSS 任务';
    } else if (!$('elapsed-main').textContent || $('elapsed-main').textContent === '00:00' && frozenElapsed > 0) {
      $('elapsed-main').textContent = fmtClock(frozenElapsed);
      $('elapsed-sub').textContent = '会话空闲';
    }
  }

  function renderState(st) {
    lastState = st;
    const status = st.status || 'idle';
    const [cn, taskCn] = STATUS[status] || [status, status];
    const pill = $('status-pill');
    pill.classList.toggle('running', status === 'running' || status === 'starting');
    pill.classList.toggle('error', status === 'error');
    $('status-text').textContent = status === 'running' ? 'DSH 正在干活' : status === 'starting' ? 'DSH 启动中' : status === 'error' ? 'DSH 出错' : '在线 · 空闲';
    $('state-main').textContent = cn;
    const dot = $('state-dot'); dot.classList.toggle('running', status === 'running' || status === 'starting'); dot.classList.toggle('error', status === 'error');
    $('state-sub').textContent = st.sessionId ? ('会话 ' + shortSession(st.sessionId)) : '等待会话启动';
    $('task-state').textContent = taskCn;
    $('task-state').classList.toggle('running', status === 'running' || status === 'starting');

    $('task-text').textContent = st.task || '还没有收到 MOSS 下发的任务。\n试着对手机说：打开电脑上的画图，画一只小猫并保存到桌面。';
    $('reply-text').textContent = st.lastText || '—';
    renderElapsed(st);

    const logs = Array.isArray(st.log) ? st.log : [];
    const sig = logs.length + '|' + (logs.length ? logs[logs.length - 1].t : 0) + '|' + (logs.length ? logs[logs.length - 1].text : '');
    if (sig !== logsSig) { logsSig = sig; lastRenderedLogs = logs; renderLogs(logs); } else if (lastRenderedLogs !== logs) { lastRenderedLogs = logs; }

    if (st.agent) {
      const a = st.agent;
      $('agent-main').textContent = a.ok ? '在线' : '离线';
      $('agent-sub').textContent = (a.tools || 0) + ' 个电脑工具 · Helper ' + (a.helper === 'persistent' ? '常驻' : a.helper || '—');
      $('k-tools').textContent = (a.tools || 0) + ' 个电脑 GUI 工具';
      $('k-moss-tools').textContent = (a.mossTools || []).join(' , ') || '—';
      $('k-helper').textContent = (a.helper || '—') + ' · ' + (a.flow || '—');
      $('k-workspace').textContent = a.workspace || '—';
    }
    const host = location.hostname || '127.0.0.1';
    const mcpUrl = 'http://' + host + ':' + (location.port || '8788') + '/mcp';
    $('k-mcp').textContent = mcpUrl;
    $('k-health').textContent = 'http://' + (host === '127.0.0.1' ? '127.0.0.1' : host) + ':' + (location.port || '8788') + '/health';
    $('k-session').textContent = st.sessionId || '—';
    $('side-mcp').textContent = (location.hostname === '127.0.0.1' ? '本机' : host) + ' 在线';
    if (!$('side-mcp').textContent) $('side-mcp').textContent = '在线';
    if (st.modelInfo) { modelInfo = st.modelInfo; paintModelCard(); }
    if (st.model && st.modelSource === 'follow' && st.upstreamModel && modelInfo && modelInfo.mode === 'follow' && modelInfo.upstreamModel !== st.upstreamModel) {
      modelInfo.upstreamModel = st.upstreamModel; modelInfo.effort = st.reasoningEffort || modelInfo.effort; paintModelCard();
    }
    if (st.modelMode) {
      // reflect the actual mode used by the running session on the card only if it matches saved config
      if (modelConfig && modelConfig.modelMode && st.modelMode !== modelConfig.modelMode) {
        // keep saved config as source of truth
      }
    }
  }

  let pollBusy = false;
  async function poll() {
    if (pollBusy) return;
    pollBusy = true;
    try {
      const r = await api('/console/state');
      const st = await r.json();
      renderState(st);
    } catch {}
    pollBusy = false;
    setTimeout(poll, 550);
  }

  /* 实时画面：预加载下一帧再替换，避免闪烁 */
  function refreshScreenNow() {
    if (screenBusy) return;
    screenBusy = true;
    clearTimeout(screenTimer);
    const reqId = ++screenRequestId;
    const next = new Image();
    let settled = false;
    const done = () => { if (settled) return; settled = true; screenBusy = false; };
    const timeout = setTimeout(() => {
      if (settled) return; done();
      if (reqId === screenRequestId) { $('screen-hint').textContent = '画面超时，重试中…'; screenTimer = setTimeout(refreshScreenNow, 1500); }
    }, 4500);
    next.onload = () => {
      if (settled) return;
      done(); clearTimeout(timeout);
      if (reqId !== screenRequestId) return;
      const img = $('screen-img');
      img.src = next.src;
      $('screen-empty').hidden = true;
      $('screen-hint').textContent = '电脑实时画面 · 最新帧已更新';
      $('screen-res').textContent = (next.naturalWidth || 0) + ' × ' + (next.naturalHeight || 0);
      screenTimer = setTimeout(refreshScreenNow, 420);
    };
    next.onerror = () => {
      if (settled) return;
      done(); clearTimeout(timeout);
      if (reqId !== screenRequestId) return;
      $('screen-hint').textContent = '画面暂不可用，2 秒后重试';
      screenTimer = setTimeout(refreshScreenNow, 2000);
    };
    next.src = '/monitor.jpg?token=' + encodeURIComponent(token) + '&t=' + Date.now();
  }

  async function stopAgent() {
    const btn = $('btn-stop');
    btn.disabled = true;
    try {
      const r = await api('/agent/stop', { method: 'POST', body: '{}' });
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '停止失败');
      toast(data.stopped ? '已急停：DSH 当前任务已终止，鼠标已释放' : '当前没有运行中的 DSH 任务');
      poll();
    } catch (err) {
      toast('急停失败：' + err.message, true);
    } finally { btn.disabled = false; }
  }

  function bind() {
    $('btn-stop').addEventListener('click', stopAgent);
    const doRefresh = () => { screenRequestId++; screenBusy = false; clearTimeout(screenTimer); refreshScreenNow(); toast('正在刷新电脑实时画面…'); };
    $('btn-refresh').addEventListener('click', doRefresh);
    $('btn-refresh-2').addEventListener('click', doRefresh);
    document.querySelectorAll('#trace-filters .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        traceFilter = chip.dataset.filter || 'all';
        document.querySelectorAll('#trace-filters .chip').forEach((c) => c.classList.toggle('active', c === chip));
        logsSig = ''; if (lastRenderedLogs.length) renderLogs(lastRenderedLogs); else if (lastState) renderLogs(lastState.log || []);
      });
    });
    document.querySelectorAll('#model-mode .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMode = btn.dataset.mode === 'custom' ? 'custom' : 'follow';
        paintModelCard();
      });
    });
    $('btn-apply-model').addEventListener('click', applyModel);
    ['in-model', 'in-provider', 'in-effort'].forEach((id) => $(id).addEventListener('input', () => { if (selectedMode === 'custom') paintModelCard(); }));
    document.querySelectorAll('.copy-btn').forEach((btn) => btn.addEventListener('click', async () => {
      const target = btn.dataset.copy === 'mcp' ? $('k-mcp').textContent : '';
      try { await navigator.clipboard.writeText(target); toast('已复制：' + target); }
      catch { toast('复制失败，请手动选择文本', true); }
    }));
    document.querySelectorAll('.nav-item').forEach((a) => a.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((x) => x.classList.toggle('active', x === a));
    }));
  }

  function tickElapsed() {
    if (lastState) renderElapsed(lastState);
    setTimeout(tickElapsed, 1000);
  }

  bind();
  loadModelConfig();
  refreshScreenNow();
  poll();
  tickElapsed();
})();
