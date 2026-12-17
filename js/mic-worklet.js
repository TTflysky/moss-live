// 采集线程：把麦克风输入切成固定长度的块，post 回主线程。
// 用 currentFrame（AudioWorklet 全局）标出块起点，主线程据此发现断流并重置重采样器。
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.blockSamples = options?.processorOptions?.blockSamples || 512;
    this.buf = new Float32Array(this.blockSamples);
    this.n = 0;
    this.startFrame = 0;
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) {
      this.n = 0;
      return true;
    }
    for (let i = 0; i < ch.length; i++) {
      if (this.n === 0) this.startFrame = currentFrame + i;
      this.buf[this.n++] = ch[i];
      if (this.n === this.blockSamples) {
        const samples = this.buf.slice();
        this.port.postMessage({ samples, startFrame: this.startFrame }, [samples.buffer]);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('mic-capture', CaptureProcessor);
