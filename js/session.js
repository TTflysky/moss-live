// 会话：WebSocket 生命周期 + 事件路由 + 字幕状态机。
// 对外只暴露 connect / close / applySession / setMic / setMuted / changeVoice，
// 界面层不需要知道任何协议字段。

import { Player } from './playback.js';
import { MicCapture } from './mic.js';

const CLOSE_GRACE_MS = 5000;

export class Session {
  constructor({ config, on = {} }) {
    this.config = config;
    this.on = on;
    this.ws = null;
    this.ctx = null;
    this.player = null;
    this.mic = null;
    this.state = 'idle';
    this.sessionId = null;
    this.attached = false;
    this.configured = false;
    this.updated = false;
    this.closing = null;
    this.usage = null;
    this.sessionStartedAt = 0;
    this.audioBytes = 0;
    this.silenceTimer = 0;
    this.micOn = false;
    this.muted = false;
    this.turns = new Map();   // 用户发言：turn → {text, done}
    this.runs = new Map();    // 模型回复：runId → {text, ended}
    this.runTurn = new Map();
    this.speechActive = false;
  }

  setState(next, detail) {
    if (this.state === next && !detail) return;
    this.state = next;
    this.on.state?.(next, detail || {});
  }

  async connect() {
    this.setState('connecting');
    await this.ensureAudio();

    const url = new URL('/rt', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (this.config.apiKey) url.searchParams.set('key', this.config.apiKey);
    if (this.config.user) url.searchParams.set('user', this.config.user);

    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    this.player = new Player({
      ctx: this.ctx,
      send: (msg) => this.sendJSON(msg),
      onPlayhead: (info) => this.on.playhead?.(info),
    });
    this.player.startTicking();

    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      ws.addEventListener('open', () => {
        settled = true;
        resolve();
      });
      ws.addEventListener('error', () => fail(new Error('无法连接本机代理，请确认 Node 服务仍在运行')));
      ws.addEventListener('close', (ev) => {
        if (!settled) {
          fail(new Error(`连接被关闭（code ${ev.code}）`));
          return;
        }
        this.handleClose(ev.code, ev.reason);
      });
      ws.addEventListener('message', (ev) => this.handleMessage(ev.data));
    });

    // 协议顺序：attach_session → media.mode → session.update → media.configure
    this.sendJSON({ action: 'attach_session', session_id: null, memory_scope: this.config.memoryScope || 'session' });
    this.sendJSON({ action: 'media.mode', binary_protocol: 'tagged-v1' });
    this.sendJSON({ action: 'session.update', session: this.buildSessionUpdate() });
    this.sendJSON({
      action: 'media.configure',
      profile: 'standard',
      output_audio: { format: 'pcm16', sample_rate: 48000 },
      input_audio: { format: 'pcm16', sample_rate: 16000 },
      playback: 'client',
    });
    this.sendJSON({ action: 'client_context.update', context: { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai' } });

    if (this.config.voice) this.sendJSON({ action: 'change_voice', voice_name: this.config.voice });
  }

  buildSessionUpdate() {
    const c = this.config;
    const session = {};
    if (c.persona && c.persona.trim()) session.persona = { name: c.personaName || 'moss-live', prompt: c.persona.trim() };
    if (c.instructions && c.instructions.trim()) session.instructions = c.instructions.trim();
    if (c.language && c.language !== 'auto') session.reply_language = c.language;
    if (c.scenario && c.scenario !== 'normal') session.scenario = { preset: c.scenario };
    const idle = Number(c.idleTimeout);
    if (Number.isFinite(idle) && idle >= 5) session.idle_timeout_s = Math.min(60, Math.max(5, idle));
    if (Number.isFinite(idle) && idle >= 5 && c.wake) session.wake_policy = { type: c.wake };
    return session;
  }

  async ensureAudio() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  async startMic() {
    if (this.micOn) return;
    if (!this.mic) {
      this.mic = new MicCapture({
        ctx: this.ctx,
        onFrame: (frame) => this.sendAudio(frame),
        onLevel: (lvl) => this.on.micLevel?.(this.muted ? 0 : lvl),
        onState: (s) => this.on.micState?.(s),
      });
      const stream = await this.mic.start();
      this.mic.setMuted(this.muted);
      this.on.deviceLabel?.(stream?.getAudioTracks()?.[0]?.label || '默认麦克风');
    }
    this.micOn = true;
    this.sendJSON({ action: 'mic_state', enabled: true });
    this.startSilence();
  }

  /** 上行：tagged-v1 下音频帧前加 0x00。 */
  sendAudio(frame) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    const pcm = new Uint8Array(frame);
    const tagged = new Uint8Array(pcm.length + 1);
    tagged.set(pcm, 1); // 第 0 字节保持 0，即音频 tag
    ws.send(tagged);
    this.audioBytes += pcm.length;
  }

  /** 说话结束后继续发静音帧，模型才能判断停顿。 */
  startSilence() {
    if (this.silenceTimer) return;
    const silent = new Uint8Array(321);
    this.silenceTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1 || !this.micOn) return;
      ws.send(silent);
    }, 20);
  }

  stopSilence() {
    clearInterval(this.silenceTimer);
    this.silenceTimer = 0;
  }

  sendJSON(msg) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  handleMessage(data) {
    if (typeof data === 'string') {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      this.handleEvent(msg);
      return;
    }
    this.handleAudio(data);
  }

  handleEvent(msg) {
    const { action, data = {} } = msg || {};
    this.on.event?.({ action, data });
    switch (action) {
      case 'session_attached':
        this.sessionId = data.session_id || null;
        this.attached = true;
        this.sessionStartedAt = performance.now();
        this.on.attached?.(data);
        this.maybeGoLive();
        break;

      case 'session.updated':
        if (data.error) {
          this.on.warning?.({ code: 'session.updated', message: data.error });
        } else {
          this.updated = true;
          this.on.configured?.({ kind: 'session', data });
          this.maybeGoLive();
        }
        break;

      case 'media.configured':
        if (data.error) {
          this.on.warning?.({ code: 'media.configured', message: data.error });
        } else {
          this.configured = true;
          this.on.configured?.({ kind: 'media', data });
          this.maybeGoLive();
        }
        break;

      case 'voice_changed':
        this.on.voiceChanged?.(data.name);
        break;

      case 'client_context.updated':
        if (data.accepted === false) this.on.warning?.({ code: 'client_context', message: data.error || '时区未被采用' });
        break;

      case 'input.speech.started':
        this.speechActive = true;
        this.on.speech?.('started');
        break;

      case 'input.speech.stopped':
        this.speechActive = false;
        this.on.speech?.('stopped');
        break;

      case 'input.transcript.updated': {
        const turn = data.turn || 'current';
        const rec = this.turns.get(turn) || { text: '', done: false };
        rec.text = data.text || '';
        this.turns.set(turn, rec);
        this.on.transcript?.({ side: 'user', turn, text: rec.text, done: false });
        break;
      }

      case 'input.transcript.done':
      case 'input.transcript.revised': {
        const turn = data.turn || 'current';
        const rec = this.turns.get(turn) || { text: '', done: false };
        rec.text = data.text || rec.text;
        rec.done = true;
        this.turns.set(turn, rec);
        this.on.transcript?.({ side: 'user', turn, text: rec.text, done: true, revised: action.endsWith('revised'), previous: data.previous });
        break;
      }

      case 'response.created':
        // 上游在开口前先发这一条，带 kind；用来提前把"正在回答"状态点亮
        if (data.run_id) this.runTurn.set(data.run_id, data.turn_id || '');
        this.on.run?.({ kind: 'created', runId: data.run_id, turnId: data.turn_id, variant: data.kind || 'speech' });
        break;

      case 'response.audio.started':
        if (data.run_id) this.runTurn.set(data.run_id, data.turn_id || '');
        this.on.run?.({ kind: 'started', runId: data.run_id, turnId: data.turn_id, variant: data.kind || 'speech' });
        break;

      case 'output.transcript.updated':
      case 'output.transcript.done': {
        const runId = data.run_id || 'current';
        const rec = this.runs.get(runId) || { text: '', ended: false };
        rec.text = data.text || rec.text;
        if (data.turn_id) this.runTurn.set(runId, data.turn_id);
        this.runs.set(runId, rec);
        this.on.transcript?.({
          side: 'agent',
          runId,
          turnId: this.runTurn.get(runId) || data.turn_id || '',
          text: rec.text,
          done: action.endsWith('.done'),
        });
        break;
      }

      case 'response.audio.context':
        this.player?.expect({ runId: data.run_id, turnId: data.turn_id, chunkId: data.chunk_id });
        break;

      case 'response.audio.done':
        this.player?.finishRun(data.run_id, data.turn_id);
        break;

      case 'response.audio.stop':
        this.player?.stopRun(data.run_id, data.turn_id, data.reason);
        this.on.run?.({ kind: 'stop', runId: data.run_id, turnId: data.turn_id, reason: data.reason });
        break;

      case 'response.ended': {
        const rec = this.runs.get(data.run_id) || { text: '' };
        this.runs.set(data.run_id, { ...rec, ended: true });
        this.on.run?.({ kind: 'ended', runId: data.run_id, turnId: data.turn_id, status: data.status });
        break;
      }

      case 'response.interrupted': {
        const heard = data.text || this.runs.get(data.run_id)?.text || '';
        this.runs.set(data.run_id, { text: heard, ended: true });
        this.on.run?.({ kind: 'interrupted', runId: data.run_id, turnId: data.turn_id, text: heard, reason: data.reason });
        break;
      }

      case 'session.paused':
        this.setState('paused');
        break;

      case 'session.resumed':
        this.setState('live');
        break;

      case 'session.closing':
        this.on.warning?.({ code: data.code, message: data.reason || '服务端预告关闭', reconnect: data.reconnect });
        break;

      case 'session.closed':
        this.usage = data.usage || null;
        this.on.usage?.(this.usage);
        this.finishClose();
        break;

      case 'error':
        this.on.warning?.({ code: data.code || data.error?.code || 'error', message: data.message || data.error?.message || data.error || '未知错误' });
        break;

      case 'relay.status':
        this.on.relayStatus?.(data);
        break;

      case 'relay.error':
        this.on.warning?.({ code: data.code || 'relay', message: data.message || '代理错误' });
        this.setState('error', { message: data.message });
        break;

      case 'response.function_call_arguments.done':
        this.on.warning?.({ code: 'tool', message: `模型请求调用工具 ${data.name}，本 demo 未配置工具执行` });
        break;

      default:
        break;
    }
  }

  handleAudio(buffer) {
    this.player?.push(buffer);
  }

  maybeGoLive() {
    if (!this.attached) return;
    this.setState('live');
    // 麦克风只在会话就绪后打开；用户拒绝授权时仍能听模型说话
    if (!this.micOn && !this.micDenied) {
      this.startMic().catch((err) => {
        this.micDenied = true;
        this.on.warning?.({ code: 'mic', message: `麦克风没打开：${err.message}` });
      });
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this.mic?.setMuted(this.muted);
    this.sendJSON({ action: 'mic_state', enabled: !this.muted });
  }

  changeVoice(voiceId) {
    this.config.voice = voiceId || '';
    if (voiceId) this.sendJSON({ action: 'change_voice', voice_name: voiceId });
  }

  applySession() {
    this.sendJSON({ action: 'session.update', session: this.buildSessionUpdate() });
  }

  /** 主动挂断：发 session.close，最多等 5 秒拿用量回执。 */
  close() {
    this.stopSilence();
    this.micOn = false;
    if (this.closing) return this.closing.promise;
    const ws = this.ws;
    if (!ws || ws.readyState > 1) {
      this.teardown();
      return Promise.resolve();
    }
    let resolveFn;
    const promise = new Promise((r) => { resolveFn = r; });
    const timer = setTimeout(() => this.teardown(), CLOSE_GRACE_MS);
    this.closing = { promise, resolve: () => { clearTimeout(timer); resolveFn(); } };
    this.sendJSON({ action: 'session.close' });
    return promise;
  }

  finishClose() {
    this.closing?.resolve();
    this.closing = null;
    setTimeout(() => this.teardown(), 60);
  }

  handleClose(code, reason) {
    if (this.state !== 'error' && this.state !== 'idle') {
      this.setState('closed', { code, reason });
    }
    this.closing?.resolve();
    this.closing = null;
    this.teardown();
  }

  teardown() {
    this.stopSilence();
    this.player?.reset();
    this.player?.stopTicking();
    this.player = null;
    this.mic?.stop();
    this.mic = null;
    this.micOn = false;
    try { this.ws?.close(1000); } catch {}
    this.ws = null;
    this.attached = false;
    this.configured = false;
    this.updated = false;
    if (this.state !== 'error') this.setState('idle');
  }

  dispose() {
    this.teardown();
    if (this.ctx) {
      try { this.ctx.close(); } catch {}
      this.ctx = null;
    }
  }
}
