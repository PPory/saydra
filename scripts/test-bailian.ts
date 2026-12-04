// Offline unit tests for Alibaba Cloud Bailian (DashScope) real-time streaming ASR:
// PCM conversion, sentence joining, hotword cleaning/sync, error mapping, and the
// WebSocket duplex state machine (pre-connect buffering, stash transitions, early
// finish, handshake failure without close, task-failed, abort, retry replay).
// Usage: npm run test:bailian
import {
  cleanHotwords,
  createBailianStream,
  floatToInt16Pcm,
  getCachedBailianVocabularyId,
  hydrateBailianVocabularyCache,
  joinBailianSentences,
  mapBailianError,
  resetBailianVocabularyCache,
  syncBailianVocabulary,
  transcribeBailianPcm,
  type BailianVocabState,
  type SocketFactory,
  type WsLike
} from '../src/main/asr/bailian'
import { ApiError, setFetch } from '../src/main/llm'

let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`)
}

class MockSocket implements WsLike {
  sent: Array<string | Uint8Array> = []
  closed = false
  headers: Record<string, string>
  private listeners = new Map<string, Array<(ev: any) => void>>()

  constructor(headers: Record<string, string>) {
    this.headers = headers
  }
  send(data: string | Uint8Array): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
  }
  addEventListener(type: string, listener: (ev: any) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(listener)
    this.listeners.set(type, arr)
  }
  emit(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }
  emitJson(obj: unknown): void {
    this.emit('message', { data: JSON.stringify(obj) })
  }
}

void (async () => {
  // --- PCM conversion ---
  const pcmBytes = floatToInt16Pcm(new Float32Array([-1.5, -1, 0, 1, 1.5]))
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength)
  check(
    'floatToInt16Pcm clamps and encodes little-endian signed 16-bit PCM',
    pcmBytes.byteLength === 10 &&
      view.getInt16(0, true) === -32768 &&
      view.getInt16(2, true) === -32768 &&
      view.getInt16(4, true) === 0 &&
      view.getInt16(6, true) === 32767 &&
      view.getInt16(8, true) === 32767
  )

  // --- sentence joining ---
  check(
    'joinBailianSentences keeps Chinese punctuation and spaces adjacent English',
    joinBailianSentences(['今天下午4点开会。', '  ', 'We use Claude', 'Code daily.']) === '今天下午4点开会。We use Claude Code daily.'
  )

  // --- hotword cleaning ---
  const hw = cleanHotwords([' Saydra ', 'saydra', '望京', 'x'.repeat(25), '', 'Claude Code'])
  check(
    'cleanHotwords trims, deduplicates, tags zh/en, and skips overly long entries',
    hw.length === 3 &&
      hw[0].text === 'Saydra' &&
      hw[0].lang === 'en' &&
      hw[1].text === '望京' &&
      hw[1].lang === 'zh' &&
      hw[2].text === 'Claude Code' &&
      hw[2].lang === 'en',
    JSON.stringify(hw)
  )

  // --- error mapping ---
  check('InvalidApiKey maps to auth', mapBailianError('InvalidApiKey', 'bad key').kind === 'auth')
  check('Arrearage maps to rate_limit', mapBailianError('Arrearage', 'overdue').kind === 'rate_limit')
  check('Throttling maps to rate_limit', mapBailianError('Throttling.RateQuota', 'limit').kind === 'rate_limit')
  check('Timeout maps to timeout', mapBailianError('RequestTimeout', 'slow').kind === 'timeout')
  check('Unknown maps to server', mapBailianError('InternalError', 'oops').kind === 'server')

  // --- duplex happy path: pre-connect buffer, stash, dedup, finish ---
  let sock!: MockSocket
  const factory: SocketFactory = (_url, headers) => (sock = new MockSocket(headers))
  const updates: Array<{ settled: string[]; tail: string }> = []
  const stream = createBailianStream({
    apiKey: 'sk-test-123',
    model: 'fun-asr-realtime',
    vocabularyId: 'vocab-abc',
    onText: (settled, tail) => updates.push({ settled, tail }),
    createSocket: factory
  })
  // Push audio BEFORE open/task-started: must buffer, not send yet
  stream.push(new Float32Array([0.1, 0.2]))
  stream.push(new Float32Array([0.3, 0.4]))
  check('audio pushed before task-started is buffered', sock.sent.length === 0 && sock.headers.Authorization === 'Bearer sk-test-123')

  sock.emit('open')
  const runMsg = JSON.parse(String(sock.sent[0]))
  check(
    'open sends run-task with model, pcm 16k and vocabulary_id',
    sock.sent.length === 1 &&
      runMsg.header.action === 'run-task' &&
      runMsg.payload.model === 'fun-asr-realtime' &&
      runMsg.payload.parameters.sample_rate === 16000 &&
      runMsg.payload.parameters.vocabulary_id === 'vocab-abc'
  )

  sock.emitJson({ header: { event: 'task-started' } })
  check(
    'task-started flushes pre-connect buffered PCM frames in order',
    sock.sent.length === 3 && sock.sent[1] instanceof Uint8Array && sock.sent[2] instanceof Uint8Array
  )

  // Live frames after ready send immediately
  stream.push(new Float32Array([0.5, 0.6]))
  check('audio pushed after task-started sends immediately', sock.sent.length === 4 && sock.sent[3] instanceof Uint8Array)

  // Partial -> Final with stash -> Duplicate final sentence_id -> Final sentence 2
  sock.emitJson({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { sentence_id: 1, text: '今天下午', end_time: null, sentence_end: false } } }
  })
  sock.emitJson({
    header: { event: 'result-generated' },
    payload: {
      output: {
        sentence: {
          sentence_id: 1,
          text: '今天下午开会。',
          end_time: 2100,
          sentence_end: true,
          stash: { text: '记得带' }
        }
      }
    }
  })
  // Duplicate final frame for sentence_id 1 must overwrite, not duplicate
  sock.emitJson({
    header: { event: 'result-generated' },
    payload: {
      output: {
        sentence: { sentence_id: 1, text: '今天下午开会。', end_time: 2100, sentence_end: true, stash: { text: '记得带上' } }
      }
    }
  })
  sock.emitJson({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { sentence_id: 2, text: '记得带上报价单。', end_time: 4000, sentence_end: true } } }
  })
  check(
    'live updates reflect partial, finalized sentence + stash transition, and dedup',
    updates.length === 4 &&
      updates[0].tail === '今天下午' &&
      updates[1].settled.join('') === '今天下午开会。' &&
      updates[1].tail === '记得带' &&
      updates[3].settled.length === 2,
    JSON.stringify(updates)
  )

  const donePromise = stream.finish(5000)
  const finMsg = JSON.parse(String(sock.sent[4]))
  check('finish sends finish-task JSON', finMsg.header.action === 'finish-task' && finMsg.header.task_id === runMsg.header.task_id)
  sock.emitJson({ header: { event: 'task-finished' } })
  const fullText = await donePromise
  check('task-finished resolves joined final text and closes socket', fullText === '今天下午开会。记得带上报价单。' && sock.closed, fullText)

  // --- early finish: user releases key before task-started arrives ---
  let earlySock!: MockSocket
  const early = createBailianStream({
    apiKey: 'sk-test-123',
    createSocket: (_u, h) => (earlySock = new MockSocket(h))
  })
  early.push(new Float32Array([0.1, 0.2, 0.3]))
  const earlyDone = early.finish(5000)
  earlySock.emit('open')
  earlySock.emitJson({ header: { event: 'task-started' } })
  const earlyFinish = JSON.parse(String(earlySock.sent[2]))
  check(
    'early finish flushes audio then sends finish-task once task-started arrives',
    earlySock.sent.length === 3 && earlySock.sent[1] instanceof Uint8Array && earlyFinish.header.action === 'finish-task'
  )
  earlySock.emitJson({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { sentence_id: 1, text: '你好。', end_time: 500, sentence_end: true } } }
  })
  earlySock.emitJson({ header: { event: 'task-finished' } })
  check('early finish resolves final transcript', (await earlyDone) === '你好。')

  // --- handshake error without close (undici behavior) rejects cleanly ---
  let errSock!: MockSocket
  const bad = createBailianStream({
    apiKey: 'sk-bad',
    createSocket: (_u, h) => (errSock = new MockSocket(h))
  })
  const badPromise = bad.finish(5000)
  errSock.emit('error', { message: 'Received network error or non-101 status code.' })
  let badErr: unknown = null
  try {
    await badPromise
  } catch (e) {
    badErr = e
  }
  check('handshake error without close rejects with network ApiError', badErr instanceof ApiError && badErr.kind === 'network')

  // --- task-failed with InvalidApiKey rejects with auth ApiError ---
  let authSock!: MockSocket
  const authStream = createBailianStream({
    apiKey: 'sk-bad',
    createSocket: (_u, h) => (authSock = new MockSocket(h))
  })
  const authP = authStream.finish(5000)
  authSock.emit('open')
  authSock.emitJson({ header: { event: 'task-failed', error_code: 'InvalidApiKey', error_message: 'Invalid API-key' } })
  let authErr: unknown = null
  try {
    await authP
  } catch (e) {
    authErr = e
  }
  check('task-failed InvalidApiKey rejects with auth ApiError', authErr instanceof ApiError && authErr.kind === 'auth')

  // --- abort closes socket and rejects pending finish ---
  let abortSock!: MockSocket
  const abortStream = createBailianStream({
    apiKey: 'sk-ok',
    createSocket: (_u, h) => (abortSock = new MockSocket(h))
  })
  const abortP = abortStream.finish(5000)
  abortStream.abort()
  let abortErr: unknown = null
  try {
    await abortP
  } catch (e) {
    abortErr = e
  }
  check('abort closes socket and rejects pending finish', abortSock.closed && abortErr instanceof ApiError)

  // --- retry helper replays long (>30 s) PCM buffer without truncating ---
  let retrySock!: MockSocket
  const retryPromise = transcribeBailianPcm('sk-ok', new Float32Array(16_000 * 40), {
    model: 'paraformer-realtime-v2',
    createSocket: (_u, h) => (retrySock = new MockSocket(h))
  })
  retrySock.emit('open')
  retrySock.emitJson({ header: { event: 'task-started' } })
  retrySock.emitJson({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { sentence_id: 1, text: '重试成功。', end_time: 400, sentence_end: true } } }
  })
  retrySock.emitJson({ header: { event: 'task-finished' } })
  check(
    'transcribeBailianPcm replays >30 s PCM without dropping frames',
    (await retryPromise) === '重试成功。' && retrySock.sent.filter((x) => x instanceof Uint8Array).length === 200
  )

  // --- hotword sync: create -> cache hit -> update -> recreate on update failure ---
  resetBailianVocabularyCache()
  const actions: string[] = []
  let savedState: BailianVocabState | null = null
  let failUpdateOnce = false
  setFetch((async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    const action = body.input?.action as string
    actions.push(action)
    if (action === 'update_vocabulary' && failUpdateOnce) {
      failUpdateOnce = false
      return new Response(JSON.stringify({ message: 'not found' }), { status: 404 })
    }
    return new Response(JSON.stringify({ output: { vocabulary_id: action === 'create_vocabulary' ? `vocab-${actions.length}` : body.input.vocabulary_id } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }) as typeof fetch)

  const v1 = await syncBailianVocabulary('sk-v', 'fun-asr-realtime', ['Saydra', '望京'], (s) => (savedState = s))
  const v1Again = await syncBailianVocabulary('sk-v', 'fun-asr-realtime', ['Saydra', '望京'])
  const v2 = await syncBailianVocabulary('sk-v', 'fun-asr-realtime', ['Saydra', '望京', 'Codex'], (s) => (savedState = s))
  failUpdateOnce = true
  const v3 = await syncBailianVocabulary('sk-v', 'fun-asr-realtime', ['Saydra', 'Typeless'], (s) => (savedState = s))
  hydrateBailianVocabularyCache(savedState)
  const cachedId = getCachedBailianVocabularyId('sk-v', 'fun-asr-realtime')
  setFetch(fetch)

  check(
    'syncBailianVocabulary creates once, caches unchanged, updates on change, and recreates if remote missing',
    v1 === 'vocab-1' &&
      v1Again === 'vocab-1' &&
      v2 === 'vocab-1' &&
      v3 === 'vocab-4' &&
      cachedId === 'vocab-4' &&
      actions.join(',') === 'create_vocabulary,update_vocabulary,update_vocabulary,create_vocabulary',
    JSON.stringify({ v1, v1Again, v2, v3, cachedId, actions })
  )

  console.log(failed ? `\n${failed} failed` : '\nall passed')
  process.exit(failed ? 1 : 0)
})()
