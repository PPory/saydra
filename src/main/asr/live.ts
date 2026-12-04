// Incremental local SenseVoice recognition while the user is still talking.
// - preview=true (流式输出 on): re-reads the sentence being spoken GAP_MS after
//   each read finishes and settles sentences at natural pauses (3–10 s).
// - preview=false (流式输出 off): quiet background chunking at natural pauses
//   (12–25 s) with near-zero CPU overhead during speech.
// In both modes, settled sentences and their exact sample offset from sample 0
// are preserved so post-stop recognition only transcribes the remaining tail.
// No Electron imports.
import { quietestCut } from './chunk'

export const LIVE_RATE = 16_000

export const GAP_MS = 300
export const BACKGROUND_GAP_MS = 1_000
const MIN_NEW_MS = 250 // less new audio than this since the last read: wait
const PAUSE_MS = 400 // this much quiet at the end of a sentence settles it
const MIN_SENTENCE_MS = 3_000 // shorter ones keep growing, so a breath doesn't split a phrase
const MAX_SENTENCE_MS = 10_000 // no pause by then: cut at the quietest spot of the last few seconds
export const BACKGROUND_MIN_MS = 12_000
export const BACKGROUND_MAX_MS = 25_000
const SEARCH_MS = 4_000
const QUIET_RMS = 0.01 // the recorder counts frames above 0.012 as voice
const FRAME_MS = 100

const ms = (n: number): number => Math.round((n * LIVE_RATE) / 1000)

// The middle of the last pause of PAUSE_MS or more that begins after `from`.
// Reads are a few hundred ms apart, so a short pause is usually over by the time we look:
// search the whole stretch, not just its end.
function lastPause(samples: Float32Array, from: number, end: number): number | null {
  const frame = ms(FRAME_MS)
  const need = PAUSE_MS / FRAME_MS
  let found: number | null = null
  let runStart = -1
  for (let s = from; s + frame <= end; s += frame) {
    let energy = 0
    for (let i = s; i < s + frame; i++) energy += samples[i] * samples[i]
    const isQuiet = Math.sqrt(energy / frame) <= QUIET_RMS
    if (isQuiet && runStart < 0) runStart = s
    if (!isQuiet) runStart = -1
    else if ((s + frame - runStart) / frame >= need) found = runStart + ms(PAUSE_MS / 2)
  }
  return found
}

// Where the sentence that started at `start` ends, if it is done by `end`.
export function sentenceEnd(
  samples: Float32Array,
  start: number,
  end: number,
  minMs = MIN_SENTENCE_MS,
  maxMs = MAX_SENTENCE_MS
): number | null {
  if (end - start < ms(minMs)) return null
  const pause = lastPause(samples, start + ms(minMs) - ms(PAUSE_MS), end)
  if (pause !== null) return pause
  if (end - start >= ms(maxMs)) return quietestCut(samples, end - ms(SEARCH_MS), end, LIVE_RATE)
  return null
}

export interface SettledLocal {
  settled: string[]
  settledSamples: number // cumulative sample count covered by `settled` from sample 0
  valid: boolean // false if any chunk read errored (caller falls back to full pass)
}

export interface LivePreviewOptions {
  preview?: boolean
}

export interface LivePreview {
  push(chunk: Float32Array): void
  // No more reads; resolves once the one in flight is done, so the final pass
  // has the model to itself.
  stop(): Promise<void>
  stats(): { runs: number; maxMs: number }
  settledResult(): SettledLocal
}

// `settled`: sentences that ended at a pause, oldest first (they never change once
// settled); `tail`: the one being spoken.
export function createLivePreview(
  transcribe: (samples: Float32Array) => Promise<string>,
  onText: (settled: string[], tail: string) => void,
  opts: LivePreviewOptions = {}
): LivePreview {
  const preview = opts.preview ?? true
  const gapMs = preview ? GAP_MS : BACKGROUND_GAP_MS
  const minMs = preview ? MIN_SENTENCE_MS : BACKGROUND_MIN_MS
  const maxMs = preview ? MAX_SENTENCE_MS : BACKGROUND_MAX_MS

  let buf = new Float32Array(ms(30_000))
  let length = 0
  let start = 0 // where the sentence being spoken begins
  let readUpTo = 0
  let settledSamples = 0
  let failed = false
  const settled: string[] = []
  let current = ''
  let shown = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let inFlight: Promise<void> | null = null
  let runs = 0
  let maxMsRun = 0

  const show = () => {
    if (!preview) return
    const key = settled.length + '\n' + current
    if (key === shown) return
    shown = key
    onText([...settled], current)
  }

  async function timed(from: number, to: number): Promise<string> {
    const t = performance.now()
    const text = await transcribe(buf.slice(from, to))
    runs++
    maxMsRun = Math.max(maxMsRun, performance.now() - t)
    return text
  }

  async function read(): Promise<void> {
    const end = length
    if (preview && end - readUpTo < ms(MIN_NEW_MS)) return
    const cut = sentenceEnd(buf, start, end, minMs, maxMs)
    if (!preview) {
      if (cut === null) return
      settled.push(await timed(start, cut))
      settledSamples += cut - start
      start = cut
      readUpTo = cut
      return
    }
    readUpTo = end
    if (cut === null) current = await timed(start, end)
    else {
      settled.push(await timed(start, cut))
      settledSamples += cut - start
      start = cut
      // The words after the cut were on screen already: read them now, so they
      // don't vanish until the next read. Skip if stop() was already called.
      current = !stopped && end - cut >= ms(MIN_NEW_MS) ? await timed(cut, end) : ''
    }
    show()
  }

  const next = () => {
    timer = setTimeout(() => {
      inFlight = read()
        .catch((err) => {
          failed = true
          console.warn('live preview failed', err)
        })
        .finally(() => {
          inFlight = null
          if (!stopped) next()
        })
    }, gapMs)
  }
  next()

  return {
    push(chunk) {
      if (stopped) return
      // Settled sentences are not read again: drop them before growing. Not while a
      // read is in flight, it holds offsets into the buffer.
      if (length + chunk.length > buf.length && start > 0 && !inFlight) {
        buf.copyWithin(0, start, length)
        length -= start
        readUpTo -= start
        start = 0
      }
      if (length + chunk.length > buf.length) {
        const bigger = new Float32Array(Math.max(buf.length * 2, length + chunk.length))
        bigger.set(buf.subarray(0, length))
        buf = bigger
      }
      buf.set(chunk, length)
      length += chunk.length
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await inFlight
    },
    stats: () => ({ runs, maxMs: Math.round(maxMsRun) }),
    settledResult: () => ({ settled: [...settled], settledSamples, valid: !failed })
  }
}
