// Android 原生会话适配层：接口与 Session 一致，内部把工作交给原生。
// 原生侧（SessionService + RealtimeSession）已把 WebSocket、麦克风、播放都接管，
// 这里只负责把界面命令转成桥调用、把原生事件还原成 Session 的回调形状。
// 浏览器里没有 window.MLS，这个模块不会被用到。

let ACTIVE = null;

/** 安装一次全局事件入口，原生用 evaluateJavascript 调 window.__mlsEmit({...}) */
export function installNativeBridge() {
  if (typeof window === 'undefined') return;
  window.__mlsEmit = (evt) => {
    if (typeof evt === 'string') {
      try { evt = JSON.parse(evt); } catch { return; }
    }
    // 工具调用的异步结果走全局回调，和当前有没有 NativeSession 无关
    if (evt.type === 'location') { window.__mlsOnLocation?.(evt); return; }
    if (evt.type === 'uriResult') { window.__mlsOnUriResult?.(evt); return; }
    if (evt.type === 'appResult') { window.__mlsOnAppResult?.(evt); return; }
    if (evt.type === 'appUpdate') { window.__mlsOnAppUpdate?.(evt); return; }
    if (evt.type === 'permission') { window.__mlsOnPermission?.(evt); return; }
    if (ACTIVE) {
      ACTIVE.handle(evt);
      return;
    }
    // 还没开始通话（空闲录声纹）时没有 NativeSession，直接把状态事件转给界面
    if (evt.type === 'voiceprint') window.__mlsOnVoiceprint?.(evt);
    else if (evt.type === 'warning') window.__mlsOnWarning?.(evt);
  };
}

/** 当前有没有可用原生桥 */
export function hasNativeBridge() {
  return typeof window !== 'undefined' && !!window.MLS && !!window.MLS.isNative;
}

export function getVoiceprintStatus() {
  try {
    return JSON.parse(window.MLS?.voiceprintStatus?.() || '{}');
  } catch {
    return {};
  }
}

export class NativeSession {
  constructor({ config, on = {} }) {
    this.config = config;
    this.on = on;
    this.attached = false;
    this.sessionId = null;
    this.connected = false;
    this.closedByUs = false;
    // 与 Session 同名，app.js 的收尾统计直接读这两个
    this.player = { playedMS: 0 };
    this.audioBytes = 0;
    ACTIVE = this;
  }

  async connect() {
    if (!window.MLS) throw new Error('原生桥不可用');
    window.MLS.start(JSON.stringify(this.config));
  }

  handle(evt) {
    const { on } = this;
    switch (evt.type) {
      case 'state': {
        const next = evt.value;
        if (next === 'live' || next === 'paused') this.connected = true;
        if (next === 'idle' || next === 'closed') this.connected = false;
        on.state?.(next, {});
        break;
      }
      case 'attached':
        this.sessionId = evt.sessionId || null;
        this.attached = true;
        on.attached?.({ session_id: this.sessionId });
        break;
      case 'configured':
        on.configured?.({ kind: evt.kind, data: evt.data });
        break;
      case 'speech':
        on.speech?.(evt.phase, evt.at);
        break;
      case 'transcript':
        if (evt.side === 'user') {
          on.transcript?.({ side: 'user', turn: evt.turn, at: evt.at, revised: !!evt.revised, text: evt.text || '', done: !!evt.done });
        } else {
          on.transcript?.({
            side: 'agent', runId: evt.runId, turnId: evt.turnId,
            text: evt.text || '', done: !!evt.done,
          });
        }
        break;
      case 'run':
        on.run?.({ kind: evt.kind, at: evt.at, runId: evt.runId, turnId: evt.turnId, status: evt.status, text: evt.text });
        break;
      case 'playhead':
        this.player.playedMS = evt.playedMS || 0;
        this.audioBytes = evt.audioBytes || 0;
        on.playhead?.({ busy: !!evt.busy, queuedMS: evt.queuedMS || 0, playedMS: this.player.playedMS });
        break;
      case 'mic':
        on.micLevel?.(evt.level || 0);
        break;
      case 'device':
        on.deviceLabel?.(evt.label || '');
        break;
      case 'voice':
        on.voiceChanged?.(evt.name || '');
        break;
      case 'usage':
        on.usage?.(evt.usage);
        break;
      case 'warning':
        on.warning?.({ code: evt.code || 'native', message: evt.message || '未知错误' });
        break;
      case 'voiceprint':
        on.voiceprint?.({
          enrolling: !!evt.enrolling,
          hasProfile: !!evt.hasProfile,
          enabled: !!evt.enabled,
          level: evt.level || 'normal',
          updatedAt: evt.updatedAt || 0,
          similarity: evt.similarity,
          profiles: Array.isArray(evt.profiles) ? evt.profiles : [],
        });
        break;
      case 'voiceprintMatch':
        on.voiceprintMatch?.({
          id: evt.id || '',
          name: evt.name || '',
          similarity: Number(evt.similarity) || 0,
          matched: !!evt.matched,
        });
        break;
      case 'videoState':
        on.videoState?.({
          source: evt.source || 'off',
          active: !!evt.active,
          negotiated: !!evt.negotiated,
          codec: evt.codec || '',
          fps: Number(evt.fps) || 0,
          bitrateKbps: Number(evt.bitrateKbps) || 0,
          maxLongSide: Number(evt.maxLongSide) || 0,
          cameraFacing: evt.cameraFacing || 'back',
          focus: evt.focus || 'auto',
          origin: evt.origin || 'none',
          message: evt.message || '',
        });
        break;
      case 'outputConfig':
        on.outputConfig?.(evt.data || {});
        break;
      case 'serverEvent':
        on.serverEvent?.({ action: evt.action || '', data: evt.data || {} });
        break;
      case 'vpProgress':
        on.vpProgress?.({
          ratio: Math.max(0, Math.min(1, Number(evt.ratio) || 0)),
          level: Number(evt.level) || 0,
        });
        break;
      default:
        break;
    }
  }

  setMuted(muted) {
    window.MLS?.setMuted(!!muted);
  }

  getLocation(highAccuracy, reqId) {
    window.MLS?.getLocation?.(!!highAccuracy, reqId);
  }

  openUri(uri, reqId) {
    window.MLS?.openUri?.(uri, reqId);
  }

  requestLocationPermission() {
    window.MLS?.requestLocationPermission?.();
  }

  permissionStatus() {
    try { return JSON.parse(window.MLS?.permissionStatus?.() || '{}'); } catch { return {}; }
  }

  setVoiceprint(enabled, level) {
    window.MLS?.setVoiceprint(!!enabled, level || 'normal');
  }

  enrollVoiceprint(seconds, config) {
    window.MLS?.enrollVoiceprint(seconds || 4, JSON.stringify(config || this.config || {}));
  }

  renameVoiceprintProfile(id, name) {
    window.MLS?.renameVoiceprintProfile(id, name);
  }

  setVoiceprintProfileEnabled(id, enabled) {
    window.MLS?.setVoiceprintProfileEnabled(id, !!enabled);
  }

  deleteVoiceprintProfile(id) {
    window.MLS?.deleteVoiceprintProfile(id);
  }

  sendJSON(msg) {
    window.MLS?.send(JSON.stringify(msg));
  }

  /** 与 Session.buildSessionUpdate 同构 */
  buildSessionUpdate() {
    const c = this.config;
    const session = {};
    if (c.persona && c.persona.trim()) session.persona = { name: c.personaName || 'moss-live', prompt: c.persona.trim() };
    let instructions = c.instructions && c.instructions.trim() ? c.instructions.trim() : '';
    if (c.memoryContext && c.memoryContext.trim()) {
      instructions = instructions ? `${instructions}\n\n${c.memoryContext.trim()}` : c.memoryContext.trim();
    }
    if (c.pcHint && c.pcHint.trim()) {
      instructions = instructions ? `${instructions}\n\n${c.pcHint.trim()}` : c.pcHint.trim();
    }
    if (instructions) session.instructions = instructions;
    if (c.language && c.language !== 'auto') session.reply_language = c.language;
    if (c.scenario && c.scenario !== 'normal') session.scenario = { preset: c.scenario };
    if (c.scenarioDesc && c.scenarioDesc.trim()) {
      session.scenario = session.scenario || {};
      session.scenario.description = c.scenarioDesc.trim();
    }
    if (Array.isArray(c.tools)) session.tools = c.tools;
    const idle = Number(c.idleTimeout);
    if (Number.isFinite(idle) && idle >= 5) session.idle_timeout_s = Math.min(60, Math.max(5, idle));
    if (Number.isFinite(idle) && idle >= 5 && c.wake) session.wake_policy = { type: c.wake };
    return session;
  }

  applySession() {
    this.sendJSON({ action: 'session.update', session: this.buildSessionUpdate() });
  }

  changeVoice(voiceId) {
    this.config.voice = voiceId || '';
    if (voiceId) this.sendJSON({ action: 'change_voice', voice_name: voiceId });
  }

  async close() {
    this.closedByUs = true;
    try { window.MLS?.stop(); } catch {}
    this.attached = false;
  }

  dispose() {
    // 只断开界面这一侧，不停止原生会话：切到别的 App 时页面可能被回收
    if (ACTIVE === this) ACTIVE = null;
  }
}
