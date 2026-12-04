// Offline checks for the live preview: when a sentence settles, what the preview
// shows while audio streams in, and how that text is laid out on the card.
// Usage: npm run test:live
import { BACKGROUND_GAP_MS, createLivePreview, GAP_MS, LIVE_RATE as RATE, sentenceEnd } from '../src/main/asr/live'
import { joinPieces } from '../src/main/asr/chunk'
import { chat, createTargetCooldown, setFetch, type ChatTarget } from '../src/main/llm'
import { acceptTidy, displayText, joinLive, revealStep } from '../src/shared/live-text'

let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`)
}

const voice = (sec: number) => new Float32Array(Math.round(sec * RATE)).map(() => (Math.random() - 0.5) * 0.3)
const quiet = (sec: number) => new Float32Array(Math.round(sec * RATE)).map(() => (Math.random() - 0.5) * 0.004)
const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) out.set(p, (at += p.length) - p.length)
  return out
}

// --- when a sentence settles ------------------------------------------------
const short = concat(voice(2), quiet(0.5))
check('a short phrase before a breath keeps growing', sentenceEnd(short, 0, short.length) === null)
const done = concat(voice(4), quiet(0.5))
const cut = sentenceEnd(done, 0, done.length)
check('a sentence followed by a pause settles', cut !== null && Math.abs(cut / RATE - 4.2) < 0.05, `cut at ${cut && cut / RATE}`)
const resumed = concat(voice(4), quiet(0.5), voice(0.5))
const missed = sentenceEnd(resumed, 0, resumed.length)
check('a pause between reads still settles', missed !== null && Math.abs(missed / RATE - 4.2) < 0.05, `cut at ${missed && missed / RATE}`)
const breath = concat(voice(4), quiet(0.25), voice(0.5))
check('a breath does not split a sentence', sentenceEnd(breath, 0, breath.length) === null)
const run = concat(voice(8), quiet(0.15), voice(2.5))
const forced = sentenceEnd(run, 0, run.length)
check(
  'no pause in 10 s: cut at the quietest spot',
  forced !== null && forced / RATE > 7.95 && forced / RATE < 8.2,
  `cut at ${forced && forced / RATE}`
)
const offset = concat(voice(5), quiet(0.5), voice(4), quiet(0.5))
const second = sentenceEnd(offset, 5.3 * RATE, offset.length)
check('later sentences measure from their own start', second !== null && Math.abs(second / RATE - 9.7) < 0.05, `cut at ${second && second / RATE}`)

// --- streaming --------------------------------------------------------------
// A fake model that "hears" one character per second of voice.
async function fakeTranscribe(samples: Float32Array): Promise<string> {
  await new Promise((r) => setTimeout(r, 20))
  let voiced = 0
  for (let s = 0; s + RATE / 10 <= samples.length; s += RATE / 10) {
    let e = 0
    for (let i = s; i < s + RATE / 10; i++) e += samples[i] * samples[i]
    if (Math.sqrt(e / (RATE / 10)) > 0.01) voiced++
  }
  return '字'.repeat(Math.round(voiced / 10))
}

async function stream(
  audio: Float32Array,
  onText: (done: string[], tail: string) => void,
  reads: (s: Float32Array) => void
) {
  const live = createLivePreview(async (s) => (reads(s), fakeTranscribe(s)), onText)
  const chunk = RATE / 5 // 200 ms, like the recorder; fed 4x faster than real time
  for (let at = 0; at < audio.length; at += chunk) {
    live.push(audio.subarray(at, at + chunk))
    await new Promise((r) => setTimeout(r, 50))
  }
  await new Promise((r) => setTimeout(r, GAP_MS * 4))
  await live.stop()
  return live.stats()
}

void (async () => {
  const events: { state: string; text: string }[] = []
  let longest = 0
  // 4 s, pause, 5 s, pause, 3 s: 12 characters in all
  const speech = concat(voice(4), quiet(0.6), voice(5), quiet(0.6), voice(3))
  const stats = await stream(
    speech,
    (done, tail) => events.push({ state: `${done.join('|')}::${tail}`, text: done.join('') + tail }),
    (s) => (longest = Math.max(longest, s.length / RATE))
  )
  const texts = events.map((e) => e.text)
  const last = texts.at(-1) ?? ''
  check(
    'preview grows as the user talks',
    events.length >= 3 &&
      events.every((e, i) => i === 0 || (e.state !== events[i - 1].state && e.text.length >= events[i - 1].text.length)),
    texts.join(' | ')
  )
  check('preview ends with everything said', last.length === 12, `${last.length} chars: ${texts.join(' | ')}`)
  check('settled sentences are not read again', longest < 6.5, `longest read ${longest.toFixed(1)} s`)
  check('reads are counted', stats.runs >= 3 && stats.maxMs > 0, JSON.stringify(stats))

  // stop() waits for the read in flight, and nothing is read after it
  let reading = 0
  let after = 0
  let stopped = false
  const live = createLivePreview(async () => {
    if (stopped) after++
    reading++
    await new Promise((r) => setTimeout(r, 300))
    reading--
    return '字'
  }, () => {})
  live.push(voice(2))
  await new Promise((r) => setTimeout(r, GAP_MS + 50))
  await live.stop()
  stopped = true
  check('stop waits for the read in flight', reading === 0)
  await new Promise((r) => setTimeout(r, GAP_MS * 3))
  check('nothing is read after stop', after === 0)

  // A long dictation: the buffer drops settled sentences instead of keeping 15 minutes.
  const long = createLivePreview(async () => '字', () => {})
  for (let i = 0; i < 40; i++) {
    long.push(concat(voice(4), quiet(0.6)))
    await new Promise((r) => setTimeout(r, GAP_MS * 2))
  }
  await long.stop()
  check('long dictations keep reading', long.stats().runs >= 40, JSON.stringify(long.stats()))
  check(
    'settledSamples stays accurate across buffer compaction',
    long.settledResult().valid && long.settledResult().settled.length >= 35 && long.settledResult().settledSamples > 150 * RATE,
    JSON.stringify({ n: long.settledResult().settled.length, sec: long.settledResult().settledSamples / RATE })
  )

  // Incremental finalization: settled chunks + remaining tail match the entire utterance
  const incAudio = concat(voice(4), quiet(0.6), voice(5), quiet(0.6), voice(3))
  const incLive = createLivePreview(fakeTranscribe, () => {})
  const chunk = RATE / 10 // 100 ms blocks, matching pcm-tap.worklet
  for (let at = 0; at < incAudio.length; at += chunk) {
    incLive.push(incAudio.subarray(at, at + chunk))
    await new Promise((r) => setTimeout(r, 25))
  }
  await new Promise((r) => setTimeout(r, GAP_MS * 3))
  await incLive.stop()
  const incRes = incLive.settledResult()
  const incTail = incRes.settledSamples < incAudio.length ? await fakeTranscribe(incAudio.subarray(incRes.settledSamples)) : ''
  const incFull = joinPieces([...incRes.settled, incTail])
  check(
    'incremental settled + remaining tail reproduces full transcript',
    incRes.valid && incRes.settled.length >= 2 && incRes.settledSamples > 9 * RATE && incFull.length === 12,
    `settled=${incRes.settled.length} offset=${(incRes.settledSamples / RATE).toFixed(2)}s full=${incFull.length}`
  )

  // Background chunking mode (preview=false): quiet until >=12 s pause, never emits UI text
  let bgShown = 0
  const bgAudio = concat(voice(13), quiet(0.6), voice(3))
  const bgLive = createLivePreview(fakeTranscribe, () => bgShown++, { preview: false })
  bgLive.push(bgAudio)
  await new Promise((r) => setTimeout(r, BACKGROUND_GAP_MS + 150))
  await bgLive.stop()
  const bgRes = bgLive.settledResult()
  const bgTail = await fakeTranscribe(bgAudio.subarray(bgRes.settledSamples))
  check(
    'background chunking settles 13 s chunk silently and leaves only 3 s tail',
    bgShown === 0 &&
      bgRes.valid &&
      bgRes.settled.length === 1 &&
      Math.abs(bgRes.settledSamples / RATE - 13.3) < 0.2 &&
      bgLive.stats().runs === 1 &&
      joinPieces([...bgRes.settled, bgTail]).length === 16,
    JSON.stringify({ bgShown, runs: bgLive.stats().runs, offsetSec: bgRes.settledSamples / RATE, bgRes, tailLen: bgTail.length })
  )

  // Any read failure marks settledResult invalid so caller falls back to full transcription
  let failOnce = true
  const errLive = createLivePreview(async () => {
    if (failOnce) {
      failOnce = false
      throw new Error('simulated decode error')
    }
    return '字'
  }, () => {})
  errLive.push(concat(voice(4), quiet(0.6)))
  await new Promise((r) => setTimeout(r, GAP_MS + 100))
  await errLive.stop()
  check('read error invalidates incremental state for safe fallback', errLive.settledResult().valid === false)

  // --- the card --------------------------------------------------------------
  const raw = displayText(['效果还是可以的', '我觉得'], [], '结构太固定')
  check('before the tidy, settled sentences join with a comma', raw.settled === '效果还是可以的，我觉得' && raw.tail === '结构太固定', JSON.stringify(raw))
  const half = displayText(['嗯效果还是可以的', '我觉得'], ['效果，还是可以的。'], '结构太固定')
  check('a tidied sentence replaces the raw one, its full stop a comma', half.settled === '效果，还是可以的，我觉得' && half.tail === '结构太固定', JSON.stringify(half))
  const ended = displayText(['明天开会'], ['明天开会。'], '')
  check('no full stop while still talking', ended.settled === '明天开会' && ended.tail === '', JSON.stringify(ended))
  const asking = displayText(['你觉得怎么样'], ['你觉得怎么样？'], '然后')
  check('marks between sentences stay', asking.settled === '你觉得怎么样？' && asking.tail === '然后', JSON.stringify(asking))
  const english = displayText(['I use Claude', 'Code daily'], [], '')
  check('english sentences join with a comma and space', english.settled === 'I use Claude, Code daily', JSON.stringify(english))
  const empty = displayText(['嗯', '明天开会'], [''], '')
  check('a sentence tidied to nothing leaves no stray comma', empty.settled === '明天开会', JSON.stringify(empty))
  const kept = displayText(Array.from({ length: 50 }, () => '字'.repeat(10)), [], '尾巴')
  check('only the end of a long dictation is kept', kept.settled.replace(/，/g, '').length === 200, String(kept.settled.length))
  check('english across settled and tail keeps a space', joinLive({ settled: 'I use Claude,', tail: 'Code' }).full === 'I use Claude, Code')
  const joined = joinLive({ settled: '结构太固定了', tail: '就每次' })
  check('the tail follows a comma, which belongs to the settled part', joined.full === '结构太固定了，就每次' && joined.split === 7, JSON.stringify(joined))
  check('a question mark needs no comma', joinLive({ settled: '对吧？', tail: '然后' }).full === '对吧？然后')

  // the light tidy may add marks and drop fillers, nothing else
  check('tidy: marks and dropped fillers pass', acceptTidy('呃那个那个我们先把这个版本发出去然后再说', '那个我们先把这个版本发出去，然后再说。'))
  check('tidy: stutters dropped pass', acceptTidy('就是这个这个结构太固定了', '就是这个结构太固定了。'))
  check('tidy: english case is not a change', acceptTidy('OK那我们就这么定了', 'ok，那我们就这么定了。'))
  check('tidy: only fillers may come back empty', acceptTidy('嗯', '') && !acceptTidy('明天下午三点开会', ''))
  check('tidy: a changed word is rejected', !acceptTidy('版本号是零点二点十五', '版本号是0.2.15'))
  check('tidy: an answer is rejected', !acceptTidy('帮我查一下北京明天的天气', '北京明天晴，最高 20 度。'))
  check('tidy: added words are rejected', !acceptTidy('明天开会', '明天上午开会'))
  check('tidy: dropping too much is rejected', !acceptTidy('这个功能我觉得做得还不错但是有两个问题', '这个功能不错'))

  const grow = revealStep('提出三', '提出三个问题')
  check('new words are typed out', grow.now === '提出三' && grow.pending === '个问题', JSON.stringify(grow))
  const fix = revealStep('提出相作', '提出三个问题')
  check('corrections show at once, only the growth is typed', fix.now === '提出三个' && fix.pending === '问题', JSON.stringify(fix))
  const shrink = revealStep('提出相作用', '提出三')
  check('shorter text replaces at once', shrink.now === '提出三' && shrink.pending === '', JSON.stringify(shrink))

  // --- live-tidy cooldown & abort -------------------------------------------
  let clock = 1000
  const cd = createTargetCooldown(5000, () => clock)
  const groq: ChatTarget = { endpoint: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'k' }, model: 'm1' }
  const custom: ChatTarget = { endpoint: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k' }, model: 'm2' }
  cd.fail(groq, 'auth')
  check('cooldown skips failed auth target', cd.filter([groq, custom]).length === 1 && cd.filter([groq, custom])[0] === custom)
  cd.fail(custom, 'server')
  check('server error does not cool down target', cd.filter([groq, custom]).length === 1 && cd.filter([groq, custom])[0] === custom)
  clock += 5000
  check('cooldown expires after window', cd.filter([groq, custom]).length === 2)
  cd.fail(groq, 'rate_limit')
  cd.clear()
  check('clear resets cooldown immediately', cd.filter([groq, custom]).length === 2)

  // AbortSignal cancels an in-flight chat without retrying
  let calls = 0
  setFetch(((_url: unknown, init?: RequestInit) => {
    calls++
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')))
    })
  }) as typeof fetch)
  const ac = new AbortController()
  const p = chat(groq.endpoint, groq.model, 'sys', '你好', { timeoutMs: 5000, attempts: 2, signal: ac.signal })
  setTimeout(() => ac.abort(), 20)
  let aborted = false
  try {
    await p
  } catch {
    aborted = ac.signal.aborted
  }
  setFetch(fetch)
  check('chat aborts cleanly on AbortSignal without retrying', aborted && calls === 1, `aborted=${aborted} calls=${calls}`)

  console.log(failed ? `\n${failed} failed` : '\nall passed')
  process.exit(failed ? 1 : 0)
})()
