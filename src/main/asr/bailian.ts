// Alibaba Cloud Bailian (阿里云百炼 / DashScope) real-time streaming ASR over WebSocket.
// Supports `fun-asr-realtime` (default) and `paraformer-realtime-v2`, streaming 16 kHz
// mono 16-bit PCM while the user talks so post-stop latency stays ~0.2–0.5 s.
// No Electron imports, so offline unit tests run directly in Node.
import { createHash, randomUUID } from 'node:crypto'
import type { BailianAsrModel } from '../../shared/types'
import { ApiError, apiRequest, type Endpoint } from '../llm'

export const BAILIAN_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
export const BAILIAN_COMPAT_BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
export const BAILIAN_CUSTOMIZATION_BASE = 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr'
export const DEFAULT_BAILIAN_MODEL: BailianAsrModel = 'fun-asr-realtime'

const CONNECT_TIMEOUT_MS = 8_000
const FINISH_TIMEOUT_MS = 10_000
const MAX_PENDING_BYTES = 16_000 * 2 * 30 // cap pre-connect buffer at 30 s (~960 KB)
const RETRY_CHUNK_SAMPLES = 3_200 // 200 ms per frame when replaying saved audio
const MAX_HOTWORDS = 500
const MAX_HOTWORD_LEN = 20

export const bailianCompatEndpoint = (apiKey: string): Endpoint => ({
  name: '阿里云百炼',
  baseUrl: BAILIAN_COMPAT_BASE,
  apiKey
})

export const bailianCustomizationEndpoint = (apiKey: string): Endpoint => ({
  name: '阿里云百炼',
  baseUrl: BAILIAN_CUSTOMIZATION_BASE,
  apiKey
})

// Minimal WebSocket shape so tests can inject a mock without network I/O.
export interface WsLike {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open', listener: () => void): void
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void
  addEventListener(type: 'error', listener: (ev: { message?: string; error?: { message?: string } }) => void): void
  addEventListener(type: 'close', listener: (ev: { code?: number; reason?: string }) => void): void
}

export type SocketFactory = (url: string, headers: Record<string, string>) => WsLike

type NodeWebSocketCtor = new (url: string, init: { headers: Record<string, string> }) => WsLike

const defaultSocketFactory: SocketFactory = (url, headers) =>
  new (WebSocket as unknown as NodeWebSocketCtor)(url, { headers })

// Convert 16 kHz mono Float32Array (-1..1) into little-endian signed 16-bit PCM bytes.
export function floatToInt16Pcm(samples: Float32Array): Uint8Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
  }
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
}

// Join finalized DashScope sentences: Chinese sentences already carry punctuation,
// while adjacent Latin/digit tokens need a space between them.
export function joinBailianSentences(parts: string[]): string {
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .reduce((acc, p) => (acc && /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(p) ? `${acc} ${p}` : acc + p), '')
}

export function mapBailianError(code?: string, message?: string): ApiError {
  const c = (code ?? '').toLowerCase()
  const detail = message || code || '实时识别失败'
  if (/invalid.?api.?key|unauthorized|access.?denied|forbidden|auth/.test(c)) {
    return new ApiError(`阿里云百炼 API key 无效或无权访问（${detail}）`, 'auth', '阿里云百炼')
  }
  if (/arrearage|quota|throttl|rate.?limit|limit.?exceeded/.test(c)) {
    const msg = /arrearage/.test(c)
      ? '阿里云百炼账户余额不足或免费额度已用完'
      : `阿里云百炼请求受限（${detail}）`
    return new ApiError(msg, 'rate_limit', '阿里云百炼')
  }
  if (/timeout/.test(c)) {
    return new ApiError('阿里云百炼实时识别超时', 'timeout', '阿里云百炼')
  }
  return new ApiError(`阿里云百炼识别失败：${detail}`, 'server', '阿里云百炼')
}

interface DashScopeMessage {
  header?: {
    event?: string
    task_id?: string
    error_code?: string
    error_message?: string
  }
  payload?: {
    output?: {
      sentence?: {
        sentence_id?: number
        text?: string
        end_time?: number | null
        sentence_end?: boolean
        stash?: { text?: string }
      }
    }
  }
}

export interface BailianStreamOptions {
  apiKey: string
  model?: BailianAsrModel
  vocabularyId?: string
  onText?: (settled: string[], tail: string) => void
  connectTimeoutMs?: number
  maxPendingBytes?: number
  createSocket?: SocketFactory
}

export interface BailianStream {
  push(chunk: Float32Array): void
  finish(timeoutMs?: number): Promise<string>
  abort(): void
}

export function createBailianStream(opts: BailianStreamOptions): BailianStream {
  const model = opts.model ?? DEFAULT_BAILIAN_MODEL
  const taskId = randomUUID()
  const createSocket = opts.createSocket ?? defaultSocketFactory
  const connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  const maxPendingBytes = opts.maxPendingBytes ?? MAX_PENDING_BYTES

  let state: 'connecting' | 'ready' | 'finishing' | 'done' | 'failed' | 'aborted' = 'connecting'
  let finishRequested = false
  let pending: Uint8Array[] = []
  let pendingBytes = 0

  // Track finalized sentences by sentence_id (or insertion order when omitted) so
  // duplicate final frames never double-append text.
  const settledOrder: number[] = []
  const settledMap = new Map<number, string>()
  let synthId = -1
  let tail = ''
  let lastShown = ''

  let connectTimer: ReturnType<typeof setTimeout> | undefined
  let finishTimer: ReturnType<typeof setTimeout> | undefined
  let failure: ApiError | null = null
  let finalText = ''
  let finishResolve: ((text: string) => void) | null = null
  let finishReject: ((err: ApiError) => void) | null = null
  let ws: WsLike | null = null

  const clearTimers = () => {
    clearTimeout(connectTimer)
    clearTimeout(finishTimer)
    connectTimer = finishTimer = undefined
  }

  const settledList = (): string[] => settledOrder.map((id) => settledMap.get(id) ?? '').filter(Boolean)

  const emitText = () => {
    if (!opts.onText) return
    const list = settledList()
    const key = `${list.join('\u0000')}\n${tail}`
    if (key === lastShown) return
    lastShown = key
    opts.onText(list, tail)
  }

  const closeQuietly = () => {
    const sock = ws
    ws = null
    if (!sock) return
    try {
      sock.close(1000)
    } catch {}
  }

  const fail = (err: ApiError) => {
    if (state === 'done' || state === 'failed' || state === 'aborted') return
    state = 'failed'
    failure = err
    pending = []
    pendingBytes = 0
    clearTimers()
    closeQuietly()
    const rej = finishReject
    finishResolve = finishReject = null
    rej?.(err)
  }

  const complete = () => {
    if (state === 'done' || state === 'failed' || state === 'aborted') return
    state = 'done'
    clearTimers()
    const parts = settledList()
    if (tail.trim()) parts.push(tail.trim())
    finalText = joinBailianSentences(parts)
    closeQuietly()
    const res = finishResolve
    finishResolve = finishReject = null
    res?.(finalText)
  }

  const sendFinish = () => {
    if (!ws || state !== 'ready') return
    state = 'finishing'
    try {
      ws.send(
        JSON.stringify({
          header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
          payload: { input: {} }
        })
      )
    } catch {
      fail(new ApiError('发送百炼结束指令失败', 'network', '阿里云百炼'))
    }
  }

  const startConnect = () => {
    connectTimer = setTimeout(() => {
      fail(new ApiError('连接阿里云百炼实时识别超时', 'timeout', '阿里云百炼'))
    }, connectTimeoutMs)

    try {
      ws = createSocket(BAILIAN_WS_URL, { Authorization: `Bearer ${opts.apiKey}` })
    } catch (err) {
      fail(new ApiError(`创建百炼连接失败：${(err as Error).message || String(err)}`, 'network', '阿里云百炼'))
      return
    }

    let opened = false
    ws.addEventListener('open', () => {
      if (state !== 'connecting' || !ws) return
      opened = true
      const parameters: Record<string, unknown> = { format: 'pcm', sample_rate: 16_000 }
      if (opts.vocabularyId) parameters.vocabulary_id = opts.vocabularyId
      try {
        ws.send(
          JSON.stringify({
            header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
            payload: {
              task_group: 'audio',
              task: 'asr',
              function: 'recognition',
              model,
              parameters,
              input: {}
            }
          })
        )
      } catch {
        fail(new ApiError('发送百炼启动指令失败', 'network', '阿里云百炼'))
      }
    })

    ws.addEventListener('message', (ev) => {
      if (state === 'done' || state === 'failed' || state === 'aborted') return
      let msg: DashScopeMessage
      try {
        msg = JSON.parse(String(ev.data)) as DashScopeMessage
      } catch {
        return
      }
      const event = msg.header?.event
      if (event === 'task-started') {
        clearTimeout(connectTimer)
        connectTimer = undefined
        if (state !== 'connecting' || !ws) return
        state = 'ready'
        // Flush audio captured while the WebSocket handshake was in flight.
        for (const chunk of pending) {
          try {
            ws.send(chunk)
          } catch {
            fail(new ApiError('向阿里云百炼发送音频失败', 'network', '阿里云百炼'))
            return
          }
        }
        pending = []
        pendingBytes = 0
        if (finishRequested) sendFinish()
        return
      }
      if (event === 'result-generated') {
        const s = msg.payload?.output?.sentence
        if (!s) return
        const text = String(s.text ?? '').trim()
        const isFinal = s.sentence_end === true || (s.end_time !== null && s.end_time !== undefined)
        if (isFinal) {
          if (text) {
            const id = typeof s.sentence_id === 'number' ? s.sentence_id : synthId--
            if (!settledMap.has(id)) settledOrder.push(id)
            settledMap.set(id, text)
          }
          tail = String(s.stash?.text ?? '').trim()
        } else {
          tail = text
        }
        emitText()
        return
      }
      if (event === 'task-finished') {
        complete()
        return
      }
      if (event === 'task-failed') {
        fail(mapBailianError(msg.header?.error_code, msg.header?.error_message))
      }
    })

    ws.addEventListener('error', (ev) => {
      // Undici WebSocket fires `error` without `close` on non-101 handshake failure.
      const detail = ev.message || ev.error?.message || ''
      fail(
        new ApiError(
          opened ? `阿里云百炼连接中断${detail ? `（${detail}）` : ''}` : '无法连接阿里云百炼实时识别，请检查网络或 API key',
          'network',
          '阿里云百炼'
        )
      )
    })

    ws.addEventListener('close', (ev) => {
      if (state === 'done' || state === 'failed' || state === 'aborted') return
      fail(
        new ApiError(
          `阿里云百炼连接提前关闭（${ev.code ?? 0}${ev.reason ? `: ${ev.reason}` : ''}）`,
          'network',
          '阿里云百炼'
        )
      )
    })
  }

  startConnect()

  return {
    push(chunk) {
      if (!chunk.length || state === 'finishing' || state === 'done' || state === 'failed' || state === 'aborted') return
      const bytes = floatToInt16Pcm(chunk)
      if (state === 'connecting') {
        if (pendingBytes + bytes.byteLength <= maxPendingBytes) {
          pending.push(bytes)
          pendingBytes += bytes.byteLength
        }
        return
      }
      if (state === 'ready' && ws) {
        try {
          ws.send(bytes)
        } catch {
          fail(new ApiError('向阿里云百炼发送音频失败', 'network', '阿里云百炼'))
        }
      }
    },
    finish(timeoutMs = FINISH_TIMEOUT_MS) {
      if (state === 'done') return Promise.resolve(finalText)
      if (state === 'failed') return Promise.reject(failure ?? new ApiError('阿里云百炼识别失败', 'network', '阿里云百炼'))
      if (state === 'aborted') return Promise.reject(new ApiError('阿里云百炼识别已取消', 'network', '阿里云百炼'))
      finishRequested = true
      return new Promise<string>((resolve, reject) => {
        finishResolve = resolve
        finishReject = reject
        finishTimer = setTimeout(() => {
          fail(new ApiError('等待阿里云百炼最终结果超时', 'timeout', '阿里云百炼'))
        }, timeoutMs)
        if (state === 'ready') sendFinish()
      })
    },
    abort() {
      if (state === 'done' || state === 'aborted') return
      state = 'aborted'
      pending = []
      pendingBytes = 0
      clearTimers()
      closeQuietly()
      const rej = finishReject
      finishResolve = finishReject = null
      rej?.(new ApiError('阿里云百炼识别已取消', 'network', '阿里云百炼'))
    }
  }
}

// Replay a complete 16 kHz PCM buffer through Bailian (used for 历史记录 → 重试).
export async function transcribeBailianPcm(
  apiKey: string,
  pcm: Float32Array,
  opts: { model?: BailianAsrModel; vocabularyId?: string; createSocket?: SocketFactory } = {}
): Promise<string> {
  const stream = createBailianStream({
    apiKey,
    model: opts.model,
    vocabularyId: opts.vocabularyId,
    // Offline replay buffers the entire clip before task-started; do not cap at 30 s.
    maxPendingBytes: Number.POSITIVE_INFINITY,
    createSocket: opts.createSocket
  })
  for (let off = 0; off < pcm.length; off += RETRY_CHUNK_SAMPLES) {
    stream.push(pcm.subarray(off, Math.min(pcm.length, off + RETRY_CHUNK_SAMPLES)))
  }
  const timeoutMs = Math.max(FINISH_TIMEOUT_MS, Math.min(45_000, Math.round((pcm.length / 16_000) * 600) + 8_000))
  return stream.finish(timeoutMs)
}

// Validate a Bailian API key: first via HTTP /models (clean 401 vs network errors),
// then via a 0-byte WebSocket run-task/finish-task handshake (costs 0 s of audio).
export async function checkBailianKey(apiKey: string, model: BailianAsrModel = DEFAULT_BAILIAN_MODEL): Promise<void> {
  await apiRequest(bailianCompatEndpoint(apiKey), '/models', { method: 'GET' }, { timeoutMs: 10_000, attempts: 1 })
  const probe = createBailianStream({ apiKey, model, connectTimeoutMs: 8_000 })
  await probe.finish(8_000)
}

// ---------- Best-effort dictionary hotword sync (never blocks dictation) ----------

export interface BailianVocabState {
  keyHash: string
  model: BailianAsrModel
  termsHash: string
  vocabularyId: string
}

let vocabCache: BailianVocabState | null = null
let vocabInFlight: Promise<string | undefined> | null = null

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

export function cleanHotwords(terms: string[]): Array<{ text: string; weight: number; lang: 'zh' | 'en' }> {
  const seen = new Set<string>()
  const out: Array<{ text: string; weight: number; lang: 'zh' | 'en' }> = []
  for (const raw of terms) {
    const text = raw.trim()
    if (!text || text.length > MAX_HOTWORD_LEN) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ text, weight: 4, lang: /[A-Za-z]/.test(text) ? 'en' : 'zh' })
    if (out.length >= MAX_HOTWORDS) break
  }
  return out
}

export function hydrateBailianVocabularyCache(saved: BailianVocabState | null): void {
  vocabCache = saved
}

export function getCachedBailianVocabularyId(apiKey: string, model: BailianAsrModel): string | undefined {
  if (!vocabCache || !apiKey) return undefined
  if (vocabCache.keyHash !== sha(apiKey) || vocabCache.model !== model) return undefined
  return vocabCache.vocabularyId
}

export function resetBailianVocabularyCache(): void {
  vocabCache = null
}

// Sync user's Saydra dictionary to DashScope's precompiled hotword list in the background.
// Reuses a persisted vocabularyId (update_vocabulary) so restarts never accumulate orphaned
// vocabularies on the user's account. Never throws: on any failure recognition runs without it.
export function syncBailianVocabulary(
  apiKey: string,
  model: BailianAsrModel,
  terms: string[],
  onSaved?: (state: BailianVocabState | null) => void
): Promise<string | undefined> {
  if (!apiKey) return Promise.resolve(undefined)
  const words = cleanHotwords(terms)
  if (!words.length) {
    vocabCache = null
    return Promise.resolve(undefined)
  }
  const keyHash = sha(apiKey)
  const termsHash = sha(words.map((w) => w.text).join('\n'))
  if (vocabCache && vocabCache.keyHash === keyHash && vocabCache.model === model && vocabCache.termsHash === termsHash) {
    return Promise.resolve(vocabCache.vocabularyId)
  }
  if (vocabInFlight) return vocabInFlight

  vocabInFlight = (async () => {
    const ep = bailianCustomizationEndpoint(apiKey)
    const reuseId = vocabCache && vocabCache.keyHash === keyHash && vocabCache.model === model ? vocabCache.vocabularyId : ''
    try {
      if (reuseId) {
        await apiRequest(
          ep,
          '/customization',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: 'speech-biasing',
              input: { action: 'update_vocabulary', vocabulary_id: reuseId, vocabulary: words }
            })
          },
          { timeoutMs: 10_000, attempts: 1 }
        )
        vocabCache = { keyHash, model, termsHash, vocabularyId: reuseId }
        onSaved?.(vocabCache)
        return reuseId
      }
    } catch {
      // Existing vocabulary may have been deleted remotely: fall through to create a fresh one.
    }
    try {
      const res = await apiRequest(
        ep,
        '/customization',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'speech-biasing',
            input: { action: 'create_vocabulary', target_model: model, prefix: 'saydra', vocabulary: words }
          })
        },
        { timeoutMs: 10_000, attempts: 1 }
      )
      const id = String((res.output as { vocabulary_id?: string } | undefined)?.vocabulary_id ?? '')
      if (id) {
        vocabCache = { keyHash, model, termsHash, vocabularyId: id }
        onSaved?.(vocabCache)
        return id
      }
    } catch (err) {
      console.warn('bailian hotword sync skipped:', err instanceof Error ? err.message : String(err))
    }
    return undefined
  })().finally(() => {
    vocabInFlight = null
  })
  return vocabInFlight
}
