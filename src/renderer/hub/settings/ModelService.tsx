// Model service building blocks shared by 设置 → 模型服务 and the first-run guide:
// settings state, service picker, key field, model picker and the 「试一下」 check.
import { useEffect, useRef, useState } from 'preact/hooks'
import { AI_SERVICES, OTHER_SERVICE, pickModel, serviceOf, type AiService } from '../../../shared/ai-services'
import {
  TRY_REFINE_SAMPLE,
  type KeySource,
  type PublicSettings,
  type RefineProvider,
  type SettingsInput,
  type TryRefineResult
} from '../../../shared/types'
import { Button, useToast } from '../ui'

export type Save = (input: SettingsInput, message?: string) => Promise<void>

export const GROQ_KEYS_URL = 'https://console.groq.com/keys'

// Settings as the page sees them, reloaded after every save.
export function useSettingsState(): [PublicSettings | null, Save] {
  const toast = useToast()
  const [s, setS] = useState<PublicSettings | null>(null)
  const reload = () => void window.rea.getSettings().then(setS)
  useEffect(reload, [])
  const save: Save = async (input, message) => {
    try {
      await window.rea.saveSettings(input)
      reload()
      if (message) toast(message)
    } catch (err) {
      toast(`保存失败：${(err as Error).message}`, 'err')
    }
  }
  return [s, save]
}

// A custom service's model names, fetched with its saved key whenever the address
// is known, so the picker is filled without pressing 「测试」 first.
// null until known; [] when the service offers no list.
export function useModelList(
  baseUrl: string,
  hasKey: boolean,
  serviceId?: string
): [string[] | null, (m: string[] | null) => void] {
  const [models, setModels] = useState<string[] | null>(null)
  useEffect(() => {
    setModels(null)
    if (!baseUrl || !hasKey) return
    let live = true
    void window.rea.testCustom(baseUrl, undefined, serviceId).then((r) => live && r.ok && r.models && setModels(r.models))
    return () => {
      live = false
    }
  }, [baseUrl, hasKey, serviceId])
  return [models, setModels]
}

// Used by the first-run Welcome guide: pick a preset or custom URL without ever
// wiping previously saved services when switching the dropdown.
export function useCustomService(s: PublicSettings | null, save: Save, onModelPicked?: () => void) {
  const services = s?.customServices ?? []
  const [id, setId] = useState('')
  const [url, setUrl] = useState('') // typed address, for 「其他」

  useEffect(() => {
    if (!s || id) return
    const first = services[0]
    if (first?.baseUrl) {
      setId(serviceOf(first.baseUrl)?.id ?? OTHER_SERVICE)
      setUrl(first.baseUrl)
    } else {
      setId(AI_SERVICES[0].id)
    }
  }, [Boolean(s)])

  const service: AiService | null = AI_SERVICES.find((x) => x.id === id) ?? null
  const baseUrl = service ? service.baseUrl : url.trim()
  const matched =
    services.find((c) => (service ? serviceOf(c.baseUrl)?.id === service.id : baseUrl && c.baseUrl === baseUrl)) ?? null
  const [models, setModels] = useModelList(matched?.baseUrl ?? '', Boolean(matched?.hasKey), matched?.id)

  useEffect(() => {
    if (!matched || matched.model || !matched.hasKey || !models) return
    const m = pickModel(serviceOf(matched.baseUrl), models)
    if (m) void save({ upsertCustomService: { id: matched.id, model: m } }).then(onModelPicked)
  }, [models, matched?.id, matched?.model, matched?.hasKey])

  // Switch the form selection locally without clearing any previously saved service.
  const choose = (next: string) => {
    setId(next)
    const preset = AI_SERVICES.find((x) => x.id === next)
    const existing = preset ? services.find((c) => serviceOf(c.baseUrl)?.id === preset.id) : null
    setUrl(preset ? preset.baseUrl : existing?.baseUrl ?? '')
    setModels(null)
  }

  return {
    id,
    service,
    matched,
    choose,
    baseUrl,
    url,
    setUrl,
    saveUrl: () => {
      const clean = url.trim()
      if (clean && matched && clean !== matched.baseUrl)
        void save({ upsertCustomService: { id: matched.id, baseUrl: clean } }, '服务地址已保存')
    },
    models: models ?? [],
    setModels,
    ready: Boolean(matched?.baseUrl && matched.hasKey && matched.model)
  }
}

export function ServiceSelect({
  value,
  addedIds = [],
  onChange
}: {
  value: string
  addedIds?: string[]
  onChange: (id: string) => void
}) {
  return (
    <select class="field select" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
      {AI_SERVICES.map((x) => (
        <option value={x.id}>
          {x.label}
          {addedIds.includes(x.id) ? '（已添加）' : ''}
        </option>
      ))}
      <option value={OTHER_SERVICE}>其他（手动填写接口地址）</option>
    </select>
  )
}

const sourceLabel = (src: KeySource) => (src === 'settings' ? '已保存' : src === 'env' ? '来自环境变量' : '未设置')

// Key field: verify with the service before saving, so a typo never breaks dictation.
export function KeyField({
  placeholder,
  source,
  stateLabel,
  saved,
  test,
  onSaved,
  onClear
}: {
  placeholder: string
  source: KeySource
  stateLabel?: string
  saved: boolean
  test: (key: string) => Promise<{ ok: boolean; message: string; models?: string[] }>
  onSaved: (key: string, models?: string[]) => Promise<void>
  onClear?: () => Promise<void>
}) {
  const [value, setValue] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    setStatus({ ok: true, message: '正在连接…' })
    const res = await test(value.trim())
    setStatus(res)
    if (res.ok && value.trim()) {
      await onSaved(value.trim(), res.models)
      setValue('')
      setStatus({ ok: true, message: `${res.message}，已保存` })
    }
    setBusy(false)
  }
  const clear = async () => {
    if (!onClear || busy) return
    setBusy(true)
    try {
      await onClear()
      setValue('')
      setStatus(null)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="key-field">
      <div class="key-row">
        <input
          class="field"
          type="password"
          autocomplete="off"
          spellcheck={false}
          value={value}
          placeholder={saved ? '已保存，留空不变' : placeholder}
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && void run()}
        />
        <Button variant={value.trim() ? 'primary' : 'outline'} loading={busy} onClick={run}>
          {value.trim() ? '验证并保存' : '测试连接'}
        </Button>
      </div>
      <p class={`key-status ${status ? (status.ok ? 'ok' : 'err') : ''}`}>
        <span>
          {status?.message ?? (
            <span class={`key-state${source !== 'none' || saved ? ' on' : ''}`}>{stateLabel ?? sourceLabel(source)}</span>
          )}
        </span>
        {source === 'settings' && onClear && (
          <>
            <span class="key-sep" aria-hidden="true">
              ·
            </span>
            <button type="button" class="key-clear" disabled={busy} onClick={() => void clear()}>
              清除
            </button>
          </>
        )}
      </p>
    </div>
  )
}

// Type any model name, or pick one from the service's list (filtered as you type).
export function ModelPicker({
  value,
  models,
  onChange,
  wide
}: {
  value: string
  models: string[]
  onChange: (model: string) => void
  wide?: boolean
}) {
  const [text, setText] = useState(value)
  const [open, setOpen] = useState(false)
  useEffect(() => setText(value), [value])

  const q = text.trim().toLowerCase()
  const list = q && q !== value.toLowerCase() ? models.filter((m) => m.toLowerCase().includes(q)) : models
  const commit = (raw: string) => {
    setOpen(false)
    const v = raw.trim()
    setText(v)
    if (v !== value) onChange(v)
  }

  return (
    <div class={`model-picker${wide ? ' wide' : ''}`}>
      <input
        class="field"
        spellcheck={false}
        value={text}
        placeholder={models.length ? '输入或选择模型' : '输入模型名，例如 deepseek-chat'}
        onFocus={() => setOpen(true)}
        onInput={(e) => {
          setText(e.currentTarget.value)
          setOpen(true)
        }}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape' && open) {
            e.stopPropagation() // close the list, not the dialog
            setOpen(false)
          }
        }}
      />
      {open && list.length > 0 && (
        <div class="model-list" role="listbox">
          {list.slice(0, 300).map((m) => (
            <button
              type="button"
              role="option"
              aria-selected={m === value}
              class={m === value ? 'on' : ''}
              // mousedown, before the input's blur commits the typed text instead
              onMouseDown={(e) => {
                e.preventDefault()
                commit(m)
              }}
            >
              {m}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// 「试一下」: one real refine with this service, so the user sees it works and keeps their words.
export function TryRefine({
  provider,
  serviceId,
  disabled,
  auto
}: {
  provider: RefineProvider
  serviceId?: string
  disabled?: boolean
  auto?: unknown
}) {
  const [res, setRes] = useState<TryRefineResult | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    setRes(null)
    try {
      setRes(await window.rea.tryRefine(provider, serviceId))
    } finally {
      setBusy(false)
    }
  }
  // Run once per new truthy `auto` (e.g. right after a key or model is saved),
  // waiting until the reloaded settings enable the button.
  const lastAuto = useRef<unknown>(undefined)
  useEffect(() => {
    if (!auto || disabled || auto === lastAuto.current) return
    lastAuto.current = auto
    void run()
  }, [auto, disabled])

  return (
    <div class="try-refine">
      <Button variant="outline" loading={busy} disabled={disabled} onClick={run}>
        试一下
      </Button>
      {res && (
        <div class={`try-result ${res.ok ? 'ok' : 'err'}`}>
          {res.ok ? (
            <>
              <p class="try-line">
                <span>原话</span>
                {TRY_REFINE_SAMPLE}
              </p>
              <p class="try-line">
                <span>整理后</span>
                <b>{res.output}</b>
              </p>
              <p class="try-meta">{res.message}</p>
            </>
          ) : (
            <p>{res.message}</p>
          )}
        </div>
      )}
    </div>
  )
}
