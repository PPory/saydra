// Which services handle recognition and refine, built from the user's settings.
import { groqEndpoint, refineModelFor } from './groq'
import { apiRequest, type ChatTarget, type Endpoint } from './llm'
import { localAsrFailed } from './asr'
import { bailianCompatEndpoint } from './asr/bailian'
import { siliconflowEndpoint } from './siliconflow'
import {
  getActiveRefineId,
  getApiKey,
  getAsrEngine,
  getBailianKey,
  getCustomBaseUrl,
  getCustomKey,
  getCustomService,
  getCustomServices,
  getOwnBailianKey,
  getRefineModel,
  getSiliconflowKey
} from './settings'
import { customServiceTitle, normalizeBaseUrl, orderRefineIds, serviceOf } from '../shared/ai-services'
import type { RefineProvider } from '../shared/types'

function endpointFrom(rawUrl: string, apiKey: string): Endpoint | null {
  const baseUrl = normalizeBaseUrl(rawUrl)
  if (!baseUrl || !apiKey) return null
  return { name: customServiceTitle(baseUrl), baseUrl, apiKey }
}

// Resolve an OpenAI-compatible endpoint for testing or inference.
// Supports looking up a specific saved service by id, matching a known preset (e.g. reusing
// Bailian ASR key for 通义千问), or falling back to the active custom service.
export function customEndpoint(baseUrl?: string, apiKey?: string, serviceId?: string): Endpoint | null {
  const svc =
    (serviceId && getCustomService(serviceId)) ||
    (baseUrl &&
      getCustomServices().find(
        (c) =>
          c.baseUrl === normalizeBaseUrl(baseUrl) ||
          (serviceOf(baseUrl) && serviceOf(c.baseUrl)?.id === serviceOf(baseUrl)?.id)
      )) ||
    null
  const url = baseUrl ?? svc?.baseUrl ?? getCustomBaseUrl()
  const bailianFallback = !apiKey && !svc?.apiKey && serviceOf(url)?.id === 'qwen' ? getOwnBailianKey() : ''
  const key = apiKey ?? svc?.apiKey ?? (bailianFallback || (baseUrl ? '' : getCustomKey()))
  return endpointFrom(url, key)
}

// One configured service, or null while its key (or the custom model) is missing.
export function refineTarget(provider: RefineProvider, chars = 0, serviceId?: string): ChatTarget | null {
  if (provider === 'groq') {
    const key = getApiKey()
    return key ? { endpoint: groqEndpoint(key), model: refineModelFor(getRefineModel(), chars) } : null
  }
  const svc = serviceId
    ? getCustomService(serviceId)
    : (() => {
        const activeId = getActiveRefineId()
        const all = getCustomServices()
        return all.find((c) => c.id === activeId) ?? all[0] ?? null
      })()
  if (!svc || !svc.model) return null
  const ep = endpointFrom(svc.baseUrl, svc.apiKey)
  return ep ? { endpoint: ep, model: svc.model } : null
}

// Active primary provider first, then every other ready provider as automatic fallback.
export function refineTargets(chars: number): ChatTarget[] {
  const map = new Map<string, ChatTarget>()
  const groq = refineTarget('groq', chars)
  if (groq) map.set('groq', groq)
  for (const svc of getCustomServices()) {
    if (!svc.model) continue
    const ep = endpointFrom(svc.baseUrl, svc.apiKey)
    if (ep) map.set(svc.id, { endpoint: ep, model: svc.model })
  }
  const ordered = orderRefineIds(getActiveRefineId(), [...map.keys()])
  return ordered.map((id) => map.get(id)!).filter(Boolean)
}

// Why dictation cannot start right now, phrased as the next step; null when ready.
export function setupProblem(): string | null {
  const engine = getAsrEngine()
  if (engine === 'groq' && !getApiKey()) return '还没填 Groq API key，已打开设置'
  if (engine === 'bailian' && !getBailianKey()) return '还没填阿里云百炼 API key，已打开设置'
  if (engine === 'siliconflow' && !getSiliconflowKey()) return '还没填硅基流动 API key，已打开设置'
  if (engine === 'local' && localAsrFailed() && !getApiKey())
    return `本地识别模型加载失败（${localAsrFailed()!.message}），请在设置里改用 Groq`
  if (!refineTargets(0).length) {
    const missingModel = getCustomServices().some((c) => c.baseUrl && c.apiKey && !c.model)
    return missingModel ? '自定义服务还没选模型，已打开设置' : '还没配置润色服务，先花一分钟设置一下'
  }
  return null
}

// Open the TLS connection while the user is still talking: a cold first
// request to a gateway costs ~1 s that the dictation would otherwise wait for.
const warmedAt = new Map<string, number>()
export function warmUpConnections(): void {
  const endpoints = refineTargets(0).map((t) => t.endpoint)
  if (getAsrEngine() === 'groq' && getApiKey()) endpoints.push(groqEndpoint(getApiKey()))
  if (getAsrEngine() === 'bailian' && getBailianKey()) endpoints.push(bailianCompatEndpoint(getBailianKey()))
  if (getAsrEngine() === 'siliconflow' && getSiliconflowKey()) endpoints.push(siliconflowEndpoint(getSiliconflowKey()))
  for (const ep of endpoints) {
    const last = warmedAt.get(ep.baseUrl) ?? 0
    if (Date.now() - last < 60_000) continue
    warmedAt.set(ep.baseUrl, Date.now())
    void apiRequest(ep, '/models', { method: 'GET' }, { timeoutMs: 5000, attempts: 1 }).catch(() => {})
  }
}
