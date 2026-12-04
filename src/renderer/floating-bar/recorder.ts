// Microphone capture for one dictation: webm/opus for upload and retries,
// 16 kHz PCM captured directly via a singleton AudioContext + AudioWorklet
// (skipping post-stop WebM decoding), and a simple voice detector.
import type { PcmSource, RecordingRequest, VoiceStats } from '../../shared/types'
import tapUrl from './pcm-tap.worklet?worker&url'

const MIME = 'audio/webm;codecs=opus'
const PCM_RATE = 16_000 // what local SenseVoice and streaming cloud ASR expect
// Frame RMS above this counts as voice. Silence with noise suppression sits
// well below 0.005; normal speech is 0.03+.
const VOICE_RMS = 0.012
const VAD_MS = 50
const CONTEXT_RESUME_TIMEOUT_MS = 500
const WORKLET_FLUSH_TIMEOUT_MS = 120

export type MicStatus = 'off' | 'opening' | 'live'

// Chromium decodes the Opus recording and resamples it to the context rate in one step.
// Used for retrying saved recordings from history, and as fallback if the worklet fails.
export async function decodePcm(blob: Blob): Promise<Float32Array | null> {
  try {
    const decoded = await new OfflineAudioContext(1, 1, PCM_RATE).decodeAudioData(await blob.arrayBuffer())
    if (decoded.numberOfChannels === 1) return decoded.getChannelData(0)
    const mono = new Float32Array(decoded.length)
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const ch = decoded.getChannelData(c)
      for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / decoded.numberOfChannels
    }
    return mono
  } catch (err) {
    console.warn('pcm decode failed', err)
    return null // main falls back to the cloud engine
  }
}

function concatPcm(parts: Float32Array[]): Float32Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Float32Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

interface Kept {
  blob: Blob
  voice: VoiceStats
  wantPcm: boolean
  pcm: Float32Array | null
  pcmSource?: PcmSource
}

interface ActiveSession {
  id: number
  seq: number
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  analyser: AnalyserNode
  tap: AudioWorkletNode | null
  recorder: MediaRecorder
  vadTimer: number
  chunks: Blob[]
  pcmChunks: Float32Array[]
  flushResolve: (() => void) | null
  flushPromise: Promise<void> | null
  wantPcm: boolean
  streamPcm: boolean
  discard: boolean
  voicedMs: number
  peakRms: number
  micOpenMs: number
  released: boolean
}

type AudioContextWithSink = AudioContext & { setSinkId?: (id: { type: 'none' }) => Promise<void> }

export function createRecorder(onStatus: (status: MicStatus, analyser: AnalyserNode | null) => void) {
  let sharedCtx: AudioContext | null = null
  let workletReady: Promise<void> | null = null
  let sessionSeq = 0
  let active: ActiveSession | null = null
  let opening = false
  let stopBeforeOpen = false
  let discardBeforeOpen = false
  let lastCancelled: Kept | null = null // kept for 「撤销」 on the cancelled alert

  const createSharedContext = (): AudioContext => {
    const ctx = new AudioContext({ sampleRate: PCM_RATE }) as AudioContextWithSink
    // Capture-only context needs no audio output device (avoids waking speakers / BT HFP).
    if (typeof ctx.setSinkId === 'function') void ctx.setSinkId({ type: 'none' }).catch(() => {})
    sharedCtx = ctx
    workletReady = ctx.audioWorklet.addModule(tapUrl).catch((err) => {
      if (sharedCtx === ctx) workletReady = null
      throw err
    })
    return ctx
  }

  async function ensureAudioContext(): Promise<AudioContext> {
    if (sharedCtx && sharedCtx.state !== 'closed') {
      try {
        if (sharedCtx.state === 'suspended') {
          await Promise.race([
            sharedCtx.resume(),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error('AudioContext resume timeout')), CONTEXT_RESUME_TIMEOUT_MS))
          ])
        }
        return sharedCtx
      } catch (err) {
        console.warn('recreating AudioContext after resume failure', err)
        void sharedCtx.close().catch(() => {})
        sharedCtx = null
        workletReady = null
      }
    }
    return createSharedContext()
  }

  function prewarm(): void {
    if (sharedCtx && sharedCtx.state !== 'closed') return
    try {
      const ctx = createSharedContext()
      // Keep suspended until recording starts; addModule still compiles the worklet.
      void workletReady?.finally(() => {
        if (sharedCtx === ctx && !active && !opening && ctx.state === 'running') void ctx.suspend().catch(() => {})
      })
    } catch (err) {
      console.warn('audio context prewarm failed', err)
    }
  }

  const statsOf = (s: ActiveSession | null): VoiceStats => ({
    voicedMs: Math.round(s?.voicedMs ?? 0),
    peakRms: Number((s?.peakRms ?? 0).toFixed(4)),
    micOpenMs: Math.round(s?.micOpenMs ?? 0)
  })

  async function send(k: Kept): Promise<void> {
    if (k.pcm) return window.rea.sendRecording(await k.blob.arrayBuffer(), MIME, k.voice, k.pcm, k.pcmSource)
    const pcm = k.wantPcm ? await decodePcm(k.blob) : null
    window.rea.sendRecording(await k.blob.arrayBuffer(), MIME, k.voice, pcm, pcm ? 'decoded' : undefined)
  }

  function flushTap(s: ActiveSession): Promise<void> {
    if (s.flushPromise) return s.flushPromise
    const tap = s.tap
    if (!tap) return (s.flushPromise = Promise.resolve())
    s.flushPromise = new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        s.flushResolve = null
        resolve()
      }
      s.flushResolve = done
      const timer = window.setTimeout(done, WORKLET_FLUSH_TIMEOUT_MS)
      try {
        tap.port.postMessage('flush')
      } catch {
        done()
      }
    })
    return s.flushPromise
  }

  function releaseSession(s: ActiveSession): void {
    if (s.released) return
    s.released = true
    clearInterval(s.vadTimer)
    try {
      s.source.disconnect()
    } catch {}
    try {
      s.analyser.disconnect()
    } catch {}
    if (s.tap) {
      s.tap.port.onmessage = null
      try {
        s.tap.disconnect()
      } catch {}
      s.tap = null
    }
    s.stream.getTracks().forEach((t) => t.stop())
    s.pcmChunks = []
    if (active === s) {
      active = null
      onStatus('off', null)
      if (sharedCtx && sharedCtx.state === 'running') void sharedCtx.suspend().catch(() => {})
    }
  }

  // The chosen microphone may have been unplugged: fall back to the system default.
  async function openMic(deviceId: string): Promise<MediaStream> {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    if (deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } })
      } catch (err) {
        console.warn('chosen microphone unavailable, using default', err)
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio: base })
  }

  async function start(req: RecordingRequest): Promise<void> {
    const myId = ++sessionSeq
    if (active) releaseSession(active)
    stopBeforeOpen = discardBeforeOpen = false
    opening = true
    const askedAt = performance.now()
    onStatus('opening', null)
    let stream: MediaStream
    let ctx: AudioContext
    try {
      ;[stream, ctx] = await Promise.all([openMic(req.deviceId), ensureAudioContext()])
    } catch (err) {
      opening = false
      onStatus('off', null)
      window.rea.sendRecordingFailed((err as Error).message || '无法访问麦克风')
      return
    }
    // Another start() superseded us, or cancel() fired while the mic was opening.
    if (myId !== sessionSeq || (stopBeforeOpen && discardBeforeOpen)) {
      opening = false
      stream.getTracks().forEach((t) => t.stop())
      if (myId === sessionSeq) {
        onStatus('off', null)
        if (sharedCtx && !active && sharedCtx.state === 'running') void sharedCtx.suspend().catch(() => {})
      }
      return
    }

    const analyser = ctx.createAnalyser()
    analyser.fftSize = ctx.sampleRate <= 24_000 ? 1024 : 2048
    analyser.smoothingTimeConstant = 0.7
    const source = ctx.createMediaStreamSource(stream)
    source.connect(analyser)

    const s: ActiveSession = {
      id: myId,
      seq: req.seq,
      stream,
      source,
      analyser,
      tap: null,
      recorder: new MediaRecorder(stream, { mimeType: MIME, audioBitsPerSecond: 32_000 }),
      vadTimer: 0,
      chunks: [],
      pcmChunks: [],
      flushResolve: null,
      flushPromise: null,
      wantPcm: req.wantPcm,
      streamPcm: req.streamPcm,
      discard: false,
      voicedMs: 0,
      peakRms: 0,
      micOpenMs: 0,
      released: false
    }

    if (req.wantPcm || req.streamPcm) {
      try {
        if (!workletReady) workletReady = ctx.audioWorklet.addModule(tapUrl)
        await workletReady
        if (myId !== sessionSeq || (stopBeforeOpen && discardBeforeOpen)) {
          opening = false
          releaseSession(s)
          return
        }
        const tap = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 0 })
        tap.port.onmessage = (e: MessageEvent<Float32Array | 'flushed'>) => {
          if (e.data === 'flushed') {
            s.flushResolve?.()
            return
          }
          if (s.released) return
          if (s.wantPcm) s.pcmChunks.push(e.data)
          if (s.streamPcm) window.rea.sendLivePcm(s.seq, e.data)
        }
        source.connect(tap)
        s.tap = tap
      } catch (err) {
        console.warn('pcm worklet unavailable, falling back to webm decode', err)
      }
    }

    opening = false
    active = s

    const frame = new Float32Array(analyser.fftSize)
    s.vadTimer = window.setInterval(() => {
      if (s.released) return
      analyser.getFloatTimeDomainData(frame)
      let sum = 0
      for (const v of frame) sum += v * v
      const rms = Math.sqrt(sum / frame.length)
      if (rms > VOICE_RMS) s.voicedMs += VAD_MS
      s.peakRms = Math.max(s.peakRms, rms)
    }, VAD_MS)

    s.recorder.ondataavailable = (e) => e.data.size && s.chunks.push(e.data)
    s.recorder.onstop = () => {
      void (async () => {
        await flushTap(s)
        const pcm = s.wantPcm && s.pcmChunks.length ? concatPcm(s.pcmChunks) : null
        const kept: Kept = {
          blob: new Blob(s.chunks, { type: MIME }),
          voice: statsOf(s),
          wantPcm: s.wantPcm,
          pcm,
          pcmSource: pcm ? 'tap' : undefined
        }
        const wasDiscarded = s.discard
        releaseSession(s)
        if (wasDiscarded) lastCancelled = kept
        else void send(kept)
      })()
    }
    s.recorder.start(250)
    s.micOpenMs = performance.now() - askedAt
    onStatus('live', analyser)
    // The key may have been released while the mic was still opening.
    if (stopBeforeOpen) {
      s.discard = discardBeforeOpen
      void flushTap(s)
      s.recorder.stop()
    }
  }

  return {
    prewarm,
    start,
    stop() {
      if (active && active.recorder.state !== 'inactive') {
        void flushTap(active)
        active.recorder.stop()
      } else if (opening) {
        stopBeforeOpen = true // start() stops right after the mic opens
      } else {
        window.rea.sendRecording(new ArrayBuffer(0), MIME, statsOf(null), null) // mic failed; unblock main
      }
    },
    cancel() {
      if (active && active.recorder.state !== 'inactive') {
        active.discard = true
        void flushTap(active)
        active.recorder.stop()
      } else if (opening) {
        discardBeforeOpen = true
        stopBeforeOpen = true
      } else if (active) {
        releaseSession(active)
      }
    },
    resendCancelled() {
      if (lastCancelled) void send(lastCancelled)
      lastCancelled = null
    }
  }
}
