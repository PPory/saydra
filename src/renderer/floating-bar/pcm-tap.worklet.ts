// Audio thread: capture 16 kHz mono PCM in 100 ms blocks for real-time streaming
// and final recognition (avoiding post-stop WebM decoding). Runs at native 16 kHz
// on a 16 kHz AudioContext, with boxcar downsampling fallback if the OS overrides it.
declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

const OUT_RATE = 16_000
const BLOCK = OUT_RATE / 10 // 100 ms = 1600 samples

class PcmTap extends AudioWorkletProcessor {
  private step = sampleRate / OUT_RATE
  private exact = Math.abs(sampleRate - OUT_RATE) < 1
  private pos = 0
  private sum = 0
  private n = 0
  private out = new Float32Array(BLOCK)
  private len = 0
  private active = true

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<unknown>) => {
      if (e.data === 'flush') {
        this.active = false
        if (this.len > 0) {
          const tail = this.out.slice(0, this.len)
          this.port.postMessage(tail, [tail.buffer])
          this.len = 0
        }
        this.port.postMessage('flushed')
      }
    }
  }

  private emitFull(): void {
    this.port.postMessage(this.out, [this.out.buffer])
    this.out = new Float32Array(BLOCK)
    this.len = 0
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.active) return false
    const ch = inputs[0]?.[0]
    if (!ch) return true
    if (this.exact) {
      let off = 0
      while (off < ch.length) {
        const take = Math.min(BLOCK - this.len, ch.length - off)
        this.out.set(ch.subarray(off, off + take), this.len)
        this.len += take
        off += take
        if (this.len === BLOCK) this.emitFull()
      }
      return true
    }
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]
      this.n++
      if (++this.pos < this.step) continue
      this.pos -= this.step
      this.out[this.len++] = this.sum / this.n
      this.sum = this.n = 0
      if (this.len === BLOCK) this.emitFull()
    }
    return true
  }
}

registerProcessor('pcm-tap', PcmTap)
