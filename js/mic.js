// 麦克风采集：任意采样率 → 16 kHz 单声道 PCM S16LE，按 20 ms 一帧输出。
// 降采样先过 FIR 低通，避免人声频段混叠；帧长不足时留尾巴，下一块补齐。

export const MIC_RATE = 16000;
export const FRAME_MS = 20;
const FRAME_SAMPLES = (MIC_RATE * FRAME_MS) / 1000; // 320

/** 窗函数 sinc 低通：系数只算一次，避免每块重算。 */
class LowPass {
  constructor(cutoff, taps = 48) {
    this.taps = taps;
    this.h = new Float32Array(taps);
    const c = (taps - 1) / 2;
    let sum = 0;
    for (let n = 0; n < taps; n++) {
      const x = n - c;
      const s = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * n) / (taps - 1));
      this.h[n] = s * w;
      sum += this.h[n];
    }
    for (let n = 0; n < taps; n++) this.h[n] /= sum;
    this.history = new Float32Array(taps - 1);
  }

  process(x) {
    const n = x.length;
    if (!n) return x;
    const t = this.taps;
    const ext = new Float32Array(t - 1 + n);
    ext.set(this.history, 0);
    ext.set(x, t - 1);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = 0; k < t; k++) acc += this.h[k] * ext[i + t - 1 - k];
      out[i] = acc;
    }
    this.history = ext.slice(ext.length - (t - 1));
    return out;
  }
}

/** 线性插值重采样：跨块保持读取位置，块与块之间不留缝。 */
class Resampler {
  constructor(inputRate, outputRate) {
    this.step = inputRate / outputRate;
    this.pos = 0;
    this.prev = 0;
  }

  process(x) {
    if (!x.length) return new Float32Array(0);
    const out = [];
    let pos = this.pos;
    const last = x.length - 1;
    while (pos < last) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const a = i < 0 ? this.prev : x[i];
      const b = x[i + 1];
      out.push(a + (b - a) * frac);
      pos += this.step;
    }
    this.pos = pos - x.length;
    this.prev = x[last];
    return Float32Array.from(out);
  }
}

function toInt16(x) {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i]));
    out[i] = Math.round(v < 0 ? v * 0x8000 : v * 0x7fff);
  }
  return out;
}

function rms(x) {
  if (!x.length) return 0;
  let acc = 0;
  for (let i = 0; i < x.length; i++) acc += x[i] * x[i];
  return Math.sqrt(acc / x.length);
}

export class MicCapture {
  constructor({ ctx, onFrame, onLevel, onState } = {}) {
    this.ctx = ctx;
    this.onFrame = onFrame;
    this.onLevel = onLevel;
    this.onState = onState;
    this.framer = null;
    this.tail = new Float32Array(0);
    this.muted = false;
    this.stream = null;
    this.node = null;
    this.source = null;
    this.sink = null;
    this.analyser = null;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    await this.ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));

    this.source = this.ctx.createMediaStreamSource(this.stream);
    const blockSamples = Math.round((this.ctx.sampleRate * FRAME_MS) / 1000);
    this.node = new AudioWorkletNode(this.ctx, 'mic-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      processorOptions: { blockSamples },
    });
    // 接一个静音增益再连到 destination：部分浏览器不拉取音频图就不跑 worklet
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(this.ctx.destination);

    this.framer = new Framer(this.ctx.sampleRate);
    this.node.port.onmessage = (ev) => this.onBlock(ev.data);
    this.onState?.('running');
    return this.stream;
  }

  onBlock({ samples, startFrame }) {
    if (!samples) return;
    const lvl = rms(samples);
    this.onLevel?.(Math.min(1, lvl * 4));
    const frames = this.framer.push(samples);
    for (const frame of frames) {
      if (this.muted) this.onFrame?.(new Int16Array(FRAME_SAMPLES).buffer);
      else this.onFrame?.(frame);
    }
  }

  setMuted(v) {
    this.muted = Boolean(v);
    // 静音只切上行内容，采集与播放继续，才能靠语音打断
  }

  stop() {
    if (this.node) this.node.port.onmessage = null;
    for (const n of [this.source, this.node, this.sink]) {
      try { n?.disconnect(); } catch {}
    }
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    this.node = null;
    this.onState?.('closed');
  }
}

class Framer {
  constructor(inputRate, outputRate = MIC_RATE, frameMs = FRAME_MS) {
    this.inputRate = inputRate;
    this.outputRate = outputRate;
    this.frameSamples = Math.round((outputRate * frameMs) / 1000);
    this.lowpass = inputRate > outputRate ? new LowPass((0.45 * outputRate) / inputRate) : null;
    this.resampler = inputRate === outputRate ? null : new Resampler(inputRate, outputRate);
    this.tail = new Float32Array(0);
  }

  push(block) {
    let x = block;
    if (this.lowpass) x = this.lowpass.process(x);
    if (this.resampler) x = this.resampler.process(x);
    const merged = new Float32Array(this.tail.length + x.length);
    merged.set(this.tail, 0);
    merged.set(x, this.tail.length);
    const frames = [];
    let off = 0;
    while (merged.length - off >= this.frameSamples) {
      const frame = toInt16(merged.subarray(off, off + this.frameSamples));
      frames.push(frame.buffer);
      off += this.frameSamples;
    }
    this.tail = merged.slice(off);
    return frames;
  }
}
