import { app, safeStorage } from 'electron'
import Store from 'electron-store'
import { DEFAULT_BINDINGS, type ShortcutBindings } from '../shared/keys'
import type { Appearance, HistoryRetention } from '../shared/hub'
import { findLanguage, MAX_TRANSLATE_LANGUAGES } from '../shared/languages'
import { normalizeBaseUrl, serviceIdForUrl, serviceOf } from '../shared/ai-services'
import type {
  AsrEngine,
  BailianAsrModel,
  CustomServicePublic,
  KeySource,
  PublicSettings,
  RefineProvider,
  SettingsInput,
  TranslateTarget
} from '../shared/types'
import { DEFAULT_BAILIAN_MODEL, type BailianVocabState } from './asr/bailian'
import { DEFAULT_REFINE_MODEL } from './groq'

// Empty on a fresh install: the model depends on the service the user brings.
export const DEFAULT_CUSTOM_MODEL = ''

export interface StoredCustomService {
  id: string
  baseUrl: string
  encryptedApiKey: string
  model: string
}

export interface ResolvedCustomService {
  id: string
  baseUrl: string
  apiKey: string
  keySource: KeySource
  reusesBailianKey: boolean
  model: string
}

interface Schema {
  encryptedApiKey: string // Groq key, base64 of safeStorage ciphertext
  refineModel: string // Groq refine model
  dictionary: string // v0.1 textarea; moved into the database on first M3 start
  saveRecordings: boolean // keep every clip for ASR comparisons
  asrEngine: AsrEngine
  refineProvider: RefineProvider // legacy ('groq' | 'custom'), kept in sync with activeRefineId
  activeRefineId: string // 'groq' or a StoredCustomService.id
  customServices: StoredCustomService[] // all added OpenAI-compatible services (preserved across switches)
  customBaseUrl: string // legacy single custom service, auto-migrated into customServices
  encryptedCustomKey: string
  customModel: string
  encryptedBailianKey: string // 阿里云百炼, for real-time streaming ASR
  bailianModel: BailianAsrModel
  bailianVocab: BailianVocabState | null
  encryptedSiliconflowKey: string // 硅基流动, for cloud recognition
  refineNotes: string // the user's own instructions, appended to the refine prompt
  shortcuts: ShortcutBindings
  interactionSounds: boolean
  appearance: Appearance
  microphoneId: string // '' = system default
  historyRetention: HistoryRetention
  translationLanguages: string[] // up to 3 target language codes
  translationActive: string // the one picked on the bar's 「翻译为」 chip
  muteWhileDictating: boolean
  showIdleBar: boolean // the idle handle stays on screen; off = only while dictating
  pasteMissedAlert: boolean // show 「复制最后的转录」 when paste seems to have missed
  livePreview: boolean // show what is heard above the pill while talking
  whisperReference: boolean // also ask Groq Whisper to check English words (when a Groq key is set)
  autoUpdate: boolean // check GitHub releases on start and every few hours
  lastRunVersion: string // a different version on start means it was just updated
  mutedByApp: boolean // we muted the speakers; undo it after a crash
}

// Created on first use, not at import: the self-test and screenshot modes switch
// userData in index.ts after imports have run, and must not touch real settings.
let instance: Store<Schema> | null = null
const store = () => (instance ??= createStore())
const createStore = () => {
  const s = new Store<Schema>({
    defaults: {
      encryptedApiKey: '',
      refineModel: DEFAULT_REFINE_MODEL,
      dictionary: '',
      saveRecordings: false,
      asrEngine: 'local',
      refineProvider: 'groq',
      activeRefineId: '',
      customServices: [],
      customBaseUrl: '',
      encryptedCustomKey: '',
      customModel: DEFAULT_CUSTOM_MODEL,
      encryptedBailianKey: '',
      bailianModel: DEFAULT_BAILIAN_MODEL,
      bailianVocab: null,
      encryptedSiliconflowKey: '',
      refineNotes: '',
      shortcuts: DEFAULT_BINDINGS,
      interactionSounds: true,
      appearance: 'system',
      microphoneId: '',
      historyRetention: 'forever',
      translationLanguages: ['en'],
      translationActive: 'en',
      muteWhileDictating: true,
      showIdleBar: true,
      pasteMissedAlert: true,
      livePreview: true,
      whisperReference: true,
      autoUpdate: true,
      lastRunVersion: '',
      mutedByApp: false
    }
  })
  migrateLegacyCustom(s)
  return s
}

// Seamless one-time migration from the old single customBaseUrl/Key/Model fields into
// customServices[] so existing users (e.g. CPA / DeepSeek) never lose their setup.
function migrateLegacyCustom(s: Store<Schema>): void {
  const list = s.get('customServices')
  const legacyUrl = normalizeBaseUrl(s.get('customBaseUrl'))
  const legacyKey = s.get('encryptedCustomKey')
  const legacyModel = s.get('customModel').trim()
  if (!list.length && (legacyUrl || legacyKey)) {
    const id = serviceIdForUrl(legacyUrl)
    s.set('customServices', [{ id, baseUrl: legacyUrl, encryptedApiKey: legacyKey, model: legacyModel }])
    if (!s.get('activeRefineId')) s.set('activeRefineId', s.get('refineProvider') === 'custom' ? id : 'groq')
    return
  }
  if (!s.get('activeRefineId')) {
    const first = list[0]?.id
    s.set('activeRefineId', s.get('refineProvider') === 'custom' && first ? first : 'groq')
  }
}

function decryptCipher(enc: string): string {
  if (!enc || !safeStorage.isEncryptionAvailable()) return ''
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return ''
  }
}

function decrypt(field: 'encryptedApiKey' | 'encryptedCustomKey' | 'encryptedBailianKey' | 'encryptedSiliconflowKey'): string {
  return decryptCipher(store().get(field))
}

function encrypt(value: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存 key')
  return safeStorage.encryptString(value).toString('base64')
}

// Saved values win; the env vars are dev-only fallbacks that never touch disk.
// The self-test may force an engine or provider without changing saved settings.
export const getApiKey = (): string => decrypt('encryptedApiKey') || process.env.GROQ_API_KEY || ''
export const getOwnBailianKey = (): string => decrypt('encryptedBailianKey') || process.env.REA_BAILIAN_API_KEY || ''
export const getSiliconflowKey = (): string => decrypt('encryptedSiliconflowKey') || process.env.REA_SF_API_KEY || ''

// All saved OpenAI-compatible services (plus any dev env-var custom service).
// Bidirectional Bailian reuse: a saved 通义千问 service with no own key reuses the Bailian ASR key.
export function getCustomServices(): ResolvedCustomService[] {
  const stored = store().get('customServices')
  const ownBailian = getOwnBailianKey()
  const resolved: ResolvedCustomService[] = stored.map((item) => {
    const ownKey = decryptCipher(item.encryptedApiKey)
    const isQwen = serviceOf(item.baseUrl)?.id === 'qwen'
    const bailianKey = !ownKey && isQwen ? ownBailian : ''
    return {
      id: item.id,
      baseUrl: normalizeBaseUrl(item.baseUrl),
      apiKey: ownKey || bailianKey,
      keySource: ownKey ? 'settings' : 'none',
      reusesBailianKey: Boolean(bailianKey),
      model: item.model.trim()
    }
  })

  const envUrl = normalizeBaseUrl(process.env.REA_CUSTOM_BASE_URL || '')
  const envKey = process.env.REA_CUSTOM_API_KEY || ''
  const envModel = (process.env.REA_CUSTOM_MODEL || '').trim()
  if (envUrl && envKey) {
    const envPreset = serviceOf(envUrl)?.id
    const idx = resolved.findIndex((c) => c.baseUrl === envUrl || (envPreset && serviceOf(c.baseUrl)?.id === envPreset))
    if (idx >= 0) {
      if (!resolved[idx].apiKey) resolved[idx] = { ...resolved[idx], apiKey: envKey, keySource: 'env', reusesBailianKey: false }
      if (!resolved[idx].model && envModel) resolved[idx] = { ...resolved[idx], model: envModel }
    } else {
      resolved.push({
        id: serviceIdForUrl(envUrl, resolved.map((c) => c.id)),
        baseUrl: envUrl,
        apiKey: envKey,
        keySource: 'env',
        reusesBailianKey: false,
        model: envModel
      })
    }
  }
  return resolved
}

export function getCustomService(id: string): ResolvedCustomService | null {
  return getCustomServices().find((c) => c.id === id) ?? null
}

// Any saved 通义千问（阿里云百炼）refine service key that Bailian ASR can reuse.
function getCustomQwenKey(): string {
  const hit = getCustomServices().find((c) => serviceOf(c.baseUrl)?.id === 'qwen' && c.keySource !== 'none' && c.apiKey)
  return hit?.apiKey ?? ''
}

export const getBailianKey = (): string => getOwnBailianKey() || getCustomQwenKey()
export const getBailianModel = (): BailianAsrModel => {
  const m = process.env.REA_BAILIAN_MODEL || store().get('bailianModel')
  return m === 'paraformer-realtime-v2' ? 'paraformer-realtime-v2' : DEFAULT_BAILIAN_MODEL
}
export const getBailianVocab = (): BailianVocabState | null => store().get('bailianVocab')
export const setBailianVocab = (v: BailianVocabState | null): void => store().set('bailianVocab', v)

export function getActiveRefineId(): string {
  const forced = process.env.REA_REFINE as RefineProvider | undefined
  const services = getCustomServices()
  if (forced === 'groq') return 'groq'
  if (forced === 'custom') {
    const envUrl = normalizeBaseUrl(process.env.REA_CUSTOM_BASE_URL || '')
    const envMatch = envUrl && services.find((c) => c.baseUrl === envUrl)
    if (envMatch) return envMatch.id
    const saved = store().get('activeRefineId')
    if (saved && saved !== 'groq' && services.some((c) => c.id === saved)) return saved
    return services[0]?.id ?? 'groq'
  }
  const saved = store().get('activeRefineId')
  if (saved === 'groq') return 'groq'
  if (saved && services.some((c) => c.id === saved)) return saved
  return store().get('refineProvider') === 'custom' && services[0] ? services[0].id : 'groq'
}

export const getRefineProvider = (): RefineProvider => (getActiveRefineId() === 'groq' ? 'groq' : 'custom')

// Active custom service (or first saved one) for backward-compatible callers.
function activeCustomService(): ResolvedCustomService | null {
  const services = getCustomServices()
  const activeId = getActiveRefineId()
  return services.find((c) => c.id === activeId) ?? services[0] ?? null
}

export const getCustomBaseUrl = (): string => activeCustomService()?.baseUrl ?? ''
export const getCustomKey = (): string => activeCustomService()?.apiKey ?? ''
export const getCustomModel = (): string => activeCustomService()?.model ?? ''
export const getRefineModel = (): string => store().get('refineModel')
export const REFINE_NOTES_MAX = 500
export const getRefineNotes = (): string => store().get('refineNotes')
export const getShortcuts = (): ShortcutBindings => ({ ...DEFAULT_BINDINGS, ...store().get('shortcuts') })
export const getInteractionSounds = (): boolean => store().get('interactionSounds')
export const getLegacyDictionary = (): string => store().get('dictionary')
export const getAppearance = (): Appearance => store().get('appearance')
export const getMicrophoneId = (): string => store().get('microphoneId')
export const getHistoryRetention = (): HistoryRetention => store().get('historyRetention')
export const getTranslationLanguages = (): string[] =>
  store().get('translationLanguages').filter((c) => findLanguage(c)).slice(0, MAX_TRANSLATE_LANGUAGES)

// The chip's language, falling back to the first one when it was removed in settings.
export function getTranslateTarget(): TranslateTarget | null {
  const languages = getTranslationLanguages()
  if (!languages.length) return null
  const saved = store().get('translationActive')
  return { active: languages.includes(saved) ? saved : languages[0], languages }
}
export function setTranslationActive(code: string): void {
  if (getTranslationLanguages().includes(code)) store().set('translationActive', code)
}
export const getMuteWhileDictating = (): boolean => store().get('muteWhileDictating')
export const getShowIdleBar = (): boolean => store().get('showIdleBar')
export const getPasteMissedAlert = (): boolean => store().get('pasteMissedAlert')
export const getLivePreview = (): boolean => store().get('livePreview')
export const getWhisperReference = (): boolean => store().get('whisperReference')
export const getAutoUpdate = (): boolean => store().get('autoUpdate')
export const getLastRunVersion = (): string => store().get('lastRunVersion')
export const setLastRunVersion = (v: string) => store().set('lastRunVersion', v)
export const getMutedByApp = (): boolean => store().get('mutedByApp')
export const setMutedByApp = (on: boolean): void => store().set('mutedByApp', on)
export const getSaveRecordings = (): boolean => store().get('saveRecordings')
export const getAsrEngine = (): AsrEngine => (process.env.REA_ASR as AsrEngine) || store().get('asrEngine')

const source = (saved: boolean, env: string | undefined): KeySource => (saved ? 'settings' : env ? 'env' : 'none')

// Launch at login is the OS's setting, not ours, so read it back from there.
const LOGIN_ARGS = ['--hidden']
// macOS passes no arguments to login items; it says whether it opened us instead.
export const isHiddenLaunch = () =>
  process.argv.includes(LOGIN_ARGS[0]) || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin)
const getLaunchAtLogin = () => app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin
function setLaunchAtLogin(on: boolean): void {
  // A dev run would register electron.exe; only the installed app may start at login.
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: LOGIN_ARGS })
}

export function getPublicSettings(): PublicSettings {
  const groqSaved = Boolean(decrypt('encryptedApiKey'))
  const services = getCustomServices()
  const customServices: CustomServicePublic[] = services.map((c) => ({
    id: c.id,
    baseUrl: c.baseUrl,
    hasKey: Boolean(c.apiKey),
    keySource: c.keySource,
    reusesBailianKey: c.reusesBailianKey || undefined,
    model: c.model
  }))
  const activeId = getActiveRefineId()
  const activeCustom = services.find((c) => c.id === activeId) ?? services[0] ?? null
  return {
    hasApiKey: Boolean(getApiKey()),
    apiKeySource: source(groqSaved, process.env.GROQ_API_KEY),
    refineModel: store().get('refineModel'),
    saveRecordings: store().get('saveRecordings'),
    asrEngine: store().get('asrEngine'),
    hasBailianKey: Boolean(getBailianKey()),
    bailianKeySource: source(Boolean(decrypt('encryptedBailianKey')), process.env.REA_BAILIAN_API_KEY),
    bailianReusesCustomKey: !getOwnBailianKey() && Boolean(getCustomQwenKey()),
    bailianModel: getBailianModel(),
    hasSiliconflowKey: Boolean(getSiliconflowKey()),
    siliconflowKeySource: source(Boolean(decrypt('encryptedSiliconflowKey')), process.env.REA_SF_API_KEY),
    refineProvider: activeId === 'groq' ? 'groq' : 'custom',
    activeRefineId: activeId,
    customServices,
    customBaseUrl: activeCustom?.baseUrl ?? '',
    hasCustomKey: Boolean(activeCustom?.apiKey),
    customKeySource: activeCustom?.keySource ?? 'none',
    customModel: activeCustom?.model ?? '',
    refineNotes: getRefineNotes(),
    shortcuts: getShortcuts(),
    interactionSounds: store().get('interactionSounds'),
    appearance: store().get('appearance'),
    microphoneId: store().get('microphoneId'),
    historyRetention: store().get('historyRetention'),
    launchAtLogin: getLaunchAtLogin(),
    translationLanguages: getTranslationLanguages(),
    muteWhileDictating: store().get('muteWhileDictating'),
    showIdleBar: store().get('showIdleBar'),
    pasteMissedAlert: store().get('pasteMissedAlert'),
    livePreview: store().get('livePreview'),
    whisperReference: store().get('whisperReference'),
    autoUpdate: store().get('autoUpdate')
  }
}

function stepBackBailianIfMissing(): void {
  if (!getBailianKey() && store().get('asrEngine') === 'bailian') store().set('asrEngine', 'local')
}

function setActiveRefine(id: string): void {
  store().set('activeRefineId', id)
  store().set('refineProvider', id === 'groq' ? 'groq' : 'custom')
}

function upsertCustom(u: NonNullable<SettingsInput['upsertCustomService']>): string {
  const list = [...store().get('customServices')]
  const normUrl = u.baseUrl !== undefined ? normalizeBaseUrl(u.baseUrl) : undefined
  const presetId = normUrl ? serviceOf(normUrl)?.id : undefined

  let idx = -1
  if (u.id) idx = list.findIndex((c) => c.id === u.id)
  if (idx < 0 && presetId) idx = list.findIndex((c) => c.id === presetId || serviceOf(c.baseUrl)?.id === presetId)
  if (idx < 0 && normUrl) idx = list.findIndex((c) => normalizeBaseUrl(c.baseUrl) === normUrl)

  let savedId: string
  if (idx >= 0) {
    const cur = list[idx]
    savedId = cur.id
    const nextEnc =
      u.apiKey === '' ? '' : u.apiKey?.trim() ? encrypt(u.apiKey.trim()) : cur.encryptedApiKey
    list[idx] = {
      id: cur.id,
      baseUrl: normUrl !== undefined ? normUrl : cur.baseUrl,
      encryptedApiKey: nextEnc,
      model: u.model !== undefined ? u.model.trim() : cur.model
    }
  } else {
    savedId = u.id || serviceIdForUrl(normUrl ?? '', list.map((c) => c.id))
    list.push({
      id: savedId,
      baseUrl: normUrl ?? '',
      encryptedApiKey: u.apiKey?.trim() ? encrypt(u.apiKey.trim()) : '',
      model: u.model?.trim() ?? ''
    })
  }
  store().set('customServices', list)
  if (u.activate) setActiveRefine(savedId)
  stepBackBailianIfMissing()
  return savedId
}

export function saveSettings(input: SettingsInput): void {
  if (input.apiKey?.trim()) store().set('encryptedApiKey', encrypt(input.apiKey.trim()))
  else if (input.apiKey === '') {
    store().set('encryptedApiKey', '')
    // If Groq was active and no key remains, step back to what still works.
    if (!getApiKey()) {
      if (store().get('asrEngine') === 'groq') store().set('asrEngine', 'local')
      if (getActiveRefineId() === 'groq') {
        const ready = getCustomServices().find((c) => c.baseUrl && c.apiKey && c.model)
        if (ready) setActiveRefine(ready.id)
      }
    }
  }

  if (input.upsertCustomService) {
    upsertCustom(input.upsertCustomService)
  } else if (
    input.customBaseUrl !== undefined ||
    input.customApiKey !== undefined ||
    input.customModel !== undefined
  ) {
    // Legacy callers (e.g. Welcome guide): upsert without wiping other saved services.
    const curId = getActiveRefineId()
    const targetId = curId !== 'groq' ? curId : store().get('customServices')[0]?.id
    upsertCustom({
      id: input.customBaseUrl !== undefined ? undefined : targetId,
      baseUrl: input.customBaseUrl,
      apiKey: input.customApiKey,
      model: input.customModel,
      activate: input.refineProvider === 'custom'
    })
  }

  if (input.removeCustomServiceId) {
    const remaining = store()
      .get('customServices')
      .filter((c) => c.id !== input.removeCustomServiceId)
    store().set('customServices', remaining)
    if (store().get('activeRefineId') === input.removeCustomServiceId) {
      const nextCustom = getCustomServices().find((c) => c.baseUrl && c.apiKey && c.model)
      setActiveRefine(getApiKey() ? 'groq' : nextCustom?.id ?? 'groq')
    }
    stepBackBailianIfMissing()
  }

  if (input.bailianKey?.trim()) store().set('encryptedBailianKey', encrypt(input.bailianKey.trim()))
  else if (input.bailianKey === '') {
    store().set('encryptedBailianKey', '')
    stepBackBailianIfMissing()
  }
  if (input.bailianModel) store().set('bailianModel', input.bailianModel)
  if (input.siliconflowKey?.trim()) store().set('encryptedSiliconflowKey', encrypt(input.siliconflowKey.trim()))
  else if (input.siliconflowKey === '') {
    store().set('encryptedSiliconflowKey', '')
    if (!getSiliconflowKey() && store().get('asrEngine') === 'siliconflow') store().set('asrEngine', 'local')
  }
  if (input.refineModel) store().set('refineModel', input.refineModel)
  if (input.refineNotes !== undefined) store().set('refineNotes', input.refineNotes.trim().slice(0, REFINE_NOTES_MAX))
  if (input.saveRecordings !== undefined) store().set('saveRecordings', input.saveRecordings)
  if (input.asrEngine) store().set('asrEngine', input.asrEngine)
  if (input.activeRefineId) {
    setActiveRefine(input.activeRefineId)
  } else if (input.refineProvider) {
    if (input.refineProvider === 'groq') setActiveRefine('groq')
    else {
      const cur = store().get('activeRefineId')
      const list = store().get('customServices')
      if (cur && cur !== 'groq' && list.some((c) => c.id === cur)) setActiveRefine(cur)
      else if (list[0]) setActiveRefine(list[0].id)
      else store().set('refineProvider', 'custom')
    }
  }
  if (input.shortcuts) store().set('shortcuts', input.shortcuts)
  if (input.interactionSounds !== undefined) store().set('interactionSounds', input.interactionSounds)
  if (input.appearance) store().set('appearance', input.appearance)
  if (input.microphoneId !== undefined) store().set('microphoneId', input.microphoneId)
  if (input.historyRetention) store().set('historyRetention', input.historyRetention)
  if (input.launchAtLogin !== undefined) setLaunchAtLogin(input.launchAtLogin)
  if (input.muteWhileDictating !== undefined) store().set('muteWhileDictating', input.muteWhileDictating)
  if (input.showIdleBar !== undefined) store().set('showIdleBar', input.showIdleBar)
  if (input.pasteMissedAlert !== undefined) store().set('pasteMissedAlert', input.pasteMissedAlert)
  if (input.livePreview !== undefined) store().set('livePreview', input.livePreview)
  if (input.whisperReference !== undefined) store().set('whisperReference', input.whisperReference)
  if (input.autoUpdate !== undefined) store().set('autoUpdate', input.autoUpdate)
  if (input.translationLanguages) {
    const before = getTranslationLanguages()
    const codes = [...new Set(input.translationLanguages)].filter((c) => findLanguage(c)).slice(0, MAX_TRANSLATE_LANGUAGES)
    store().set('translationLanguages', codes)
    // A newly added language becomes the active one: adding it means wanting it now.
    const added = codes.find((c) => !before.includes(c))
    if (added) store().set('translationActive', added)
  }
}
