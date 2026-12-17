// 下行音频播放 + 播放回执。
// 协议要求回执按「实际播完」触发，所以不能用服务端时间估算，必须让 WebAudio 调度后按
// 音频时钟逐块结算：一块真播完 → playback.chunk.completed；整轮真播完 → playback.completed；
// 被打断 → 停掉未播块，回传已播毫秒 → playback.stopped。

export const OUT_RATE = 48000;

const LEAD_SECONDS = 0.08; // 排队缓冲，抖动时不容易断音

export function pcm16ToFloat(bytes) {
  const view = new DataView(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length);
  const n = Math.floor(view.byteLength / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}

export class Player {
  /**
   * @param {AudioContext} ctx 采样率应与下行一致（48000）
   * @param {(msg:object)=>void} send 发回执的通道
   */
  constructor({ ctx, send, onPlayhead } = {}) {
    this.ctx = ctx;
    this.send = send;
    this.onPlayhead = onPlayhead;
    this.gain = ctx.createGain();
    this.gain.connect(ctx.destination);

    this.queue = [];             // 待播块 {chunkId, runId, turnId, payload, durationMS}
    this.live = [];              // 已排进音频图 {chunk, source, start, end}
    this.nextStart = 0;
    // 上游会把十几条 context 一次推完，音频二进制随后才到。
    // 必须按 FIFO 排着，只留一个"当前上下文"会把 chunk_id 全部对错。
    this.contexts = [];
    this.doneRuns = new Set();   // 服务端说 audio.done 的 run
    this.ackedRuns = new Set();  // 已回 playback.completed 的 run
    this.stoppedRuns = new Set();
    this.playedMS = 0;
    this.tickHandle = 0;
  }

  get busy() {
    return this.queue.length > 0 || this.live.length > 0;
  }

  /** response.audio.context 到了，按到达顺序排进队列。 */
  expect({ runId, turnId, chunkId }) {
    this.contexts.push({ runId, turnId, chunkId });
    if (this.contexts.length > 512) this.contexts.shift();
  }

  /** 二进制 PCM 帧到达，取队首上下文配对。 */
  push(bytes) {
    const ref = this.contexts.shift() || { runId: '', turnId: '', chunkId: '' };
    const samples = pcm16ToFloat(bytes);
    const durationMS = (samples.length / OUT_RATE) * 1000;
    this.queue.push({ ...ref, payload: samples, durationMS });
    this.schedule();
  }

  schedule() {
    const now = this.ctx.currentTime;
    if (this.nextStart < now + LEAD_SECONDS) this.nextStart = now + LEAD_SECONDS;

    while (this.queue.length) {
      const chunk = this.queue.shift();
      if (this.stoppedRuns.has(chunk.runId)) continue;
      const buf = this.ctx.createBuffer(1, Math.max(1, chunk.payload.length), OUT_RATE);
      buf.getChannelData(0).set(chunk.payload);
      const source = this.ctx.createBufferSource();
      source.buffer = buf;
      source.connect(this.gain);
      const start = this.nextStart;
      const end = start + chunk.durationMS / 1000;
      source.start(start);
      this.live.push({ chunk, source, start, end });
      this.nextStart = end;
    }
  }

  /** 按音频时钟结算，播完的块发回执。 */
  tick() {
    const now = this.ctx.currentTime;
    while (this.live.length && this.live[0].end <= now) {
      const rec = this.live.shift();
      this.playedMS += rec.chunk.durationMS;
      this.send({
        action: 'playback.chunk.completed',
        run_id: rec.chunk.runId,
        turn_id: rec.chunk.turnId,
        chunk_id: rec.chunk.chunkId,
      });
      this.maybeFinish(rec.chunk.runId, rec.chunk.turnId);
    }
    this.onPlayhead?.({
      busy: this.busy,
      queuedMS: this.live.reduce((acc, r) => acc + Math.max(0, r.end - now) * 1000, 0)
        + this.queue.reduce((acc, c) => acc + c.durationMS, 0),
      playedMS: this.playedMS,
    });
  }

  /** response.audio.done：服务端已发完这一轮，本地播完就回 playback.completed。 */
  finishRun(runId, turnId) {
    if (!runId) return;
    this.doneRuns.add(runId);
    this.maybeFinish(runId, turnId);
  }

  maybeFinish(runId, turnId) {
    if (!runId || !this.doneRuns.has(runId) || this.ackedRuns.has(runId) || this.stoppedRuns.has(runId)) return;
    const pending = this.queue.some((c) => c.runId === runId) || this.live.some((r) => r.chunk.runId === runId);
    if (pending) return;
    this.ackedRuns.add(runId);
    this.send({ action: 'playback.completed', run_id: runId, turn_id: turnId || '' });
  }

  /** response.audio.stop：立刻停掉这一轮，回报已播时长。 */
  stopRun(runId, turnId, reason) {
    if (!runId) return;
    this.stoppedRuns.add(runId);
    const now = this.ctx.currentTime;
    let partialMS = 0;
    const keep = [];
    for (const rec of this.live) {
      if (rec.chunk.runId !== runId) {
        keep.push(rec);
        continue;
      }
      if (rec.start <= now && now < rec.end) partialMS += (now - rec.start) * 1000;
      try { rec.source.stop(); } catch {}
      try { rec.source.disconnect(); } catch {}
    }
    this.live = keep;
    this.queue = this.queue.filter((c) => c.runId !== runId);
    if (!this.live.length) this.nextStart = now;

    this.send({
      action: 'playback.stopped',
      run_id: runId,
      turn_id: turnId || '',
      played_audio_ms: Math.round(partialMS),
      reason: reason || 'interrupted',
    });
  }

  /** 停止一切（换会话 / 挂断）。 */
  reset() {
    for (const rec of this.live) {
      try { rec.source.stop(); } catch {}
      try { rec.source.disconnect(); } catch {}
    }
    this.live = [];
    this.queue = [];
    this.contexts = [];
    this.nextStart = 0;
    this.doneRuns.clear();
    this.ackedRuns.clear();
    this.stoppedRuns.clear();
    this.playedMS = 0;
  }

  startTicking() {
    if (this.tickHandle) return;
    this.tickHandle = setInterval(() => this.tick(), 40);
  }

  stopTicking() {
    clearInterval(this.tickHandle);
    this.tickHandle = 0;
  }
}
