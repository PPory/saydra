// Settings dialog over the hub: 设置, 模型服务, 关于.
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { AppInfo, Appearance, UpdateState } from '../../../shared/hub'
import { IS_MAC, type Shortcut, type ShortcutBindings } from '../../../shared/keys'
import type { AsrEngine, BailianAsrModel, CustomServicePublic, PublicSettings } from '../../../shared/types'
import { Button, Icon, IconButton, Segmented, Switch, type IconName } from '../ui'
import { MicModal, Row, Section, ShortcutInput, TranslationLanguages } from './Controls'
import { GROQ_KEYS_URL, KeyField, ModelPicker, ServiceSelect, TryRefine, useModelList, useSettingsState, type Save } from './ModelService'
import { AI_SERVICES, customServiceTitle, OTHER_SERVICE, pickModel, serviceIdForUrl, serviceOf } from '../../../shared/ai-services'

export type SettingsPage = 'settings' | 'models' | 'about'

const MENU: { key: SettingsPage; label: string; icon: IconName }[] = [
  { key: 'settings', label: '设置', icon: 'settings' },
  { key: 'models', label: '模型服务', icon: 'model' },
  { key: 'about', label: '关于', icon: 'info' }
]

function GeneralPage({ s, save }: { s: PublicSettings; save: Save }) {
  const [micOpen, setMicOpen] = useState(false)
  const [micName, setMicName] = useState('自动检测')
  useEffect(() => {
    if (!s.microphoneId) return setMicName('自动检测')
    void navigator.mediaDevices.enumerateDevices().then((list) => {
      setMicName(list.find((d) => d.deviceId === s.microphoneId)?.label || '已选择的麦克风')
    })
  }, [s.microphoneId])

  const setShortcut = (target: keyof ShortcutBindings) => (keys: Shortcut) =>
    save({ shortcuts: { ...s.shortcuts, [target]: keys } }, '快捷键已更新')

  return (
    <div class="set-page">
      <h2 class="set-title">设置</h2>
      <Section icon="keyboard" title="快捷键">
        <Row title="语音输入" description="按住说话，轻按进入免提。" top>
          <ShortcutInput target="dictate" value={s.shortcuts.dictate} canDisable={false} onChange={setShortcut('dictate')} />
        </Row>
        <Row title="翻译" description="按下开始或停止翻译。" top>
          <ShortcutInput target="translate" value={s.shortcuts.translate} canDisable onChange={setShortcut('translate')} />
        </Row>
        <Row title="改写选中文字" description="选中文字后语音改写或提问。" top>
          <ShortcutInput target="ask" value={s.shortcuts.ask} canDisable onChange={setShortcut('ask')} />
        </Row>
        <Row title="粘贴上一次转录" description="重新粘贴最近一次结果。" top>
          <ShortcutInput target="pasteLast" value={s.shortcuts.pasteLast} canDisable onChange={setShortcut('pasteLast')} />
        </Row>
      </Section>
      <Section icon="translate" title="语言">
        <Row title="翻译目标" description="最多选 3 种语言，录音时可切换。" top>
          <TranslationLanguages
            value={s.translationLanguages}
            onChange={(codes) => save({ translationLanguages: codes }, '翻译目标已更新')}
          />
        </Row>
      </Section>
      <Section icon="volume" title="音频">
        <Row title="麦克风" description="录音输入设备。">
          <Button variant="outline" class="mic-button" onClick={() => setMicOpen(true)}>
            <span>{micName}</span>
            <Icon name="chevron" />
          </Button>
        </Row>
        <Row title="交互声音" description="开始和停止时播放提示音。">
          <Switch label="交互声音" checked={s.interactionSounds} onChange={(v) => save({ interactionSounds: v })} />
        </Row>
        <Row title="语音输入时静音" description="录音时静音其他音频。">
          <Switch label="语音输入时静音" checked={s.muteWhileDictating} onChange={(v) => save({ muteWhileDictating: v })} />
        </Row>
        <Row
          title="流式输出"
          description={
            s.asrEngine === 'bailian'
              ? '说话时实时显示字幕，说完后润色。'
              : s.asrEngine !== 'local'
                ? '仅本机和阿里云百炼支持实时字幕。'
                : !s.hasApiKey && s.hasCustomKey
                  ? '实时显示字幕；未配 Groq 时逐句调用当前 AI。'
                  : '说话时实时显示字幕，说完后润色。'
          }
        >
          <Switch
            label="流式输出"
            checked={s.livePreview && (s.asrEngine === 'local' || s.asrEngine === 'bailian')}
            disabled={s.asrEngine !== 'local' && s.asrEngine !== 'bailian'}
            onChange={(v) => save({ livePreview: v })}
          />
        </Row>
      </Section>
      <Section icon="system" title="常规">
        <Row title="外观" description="明亮、黑暗或跟随系统。">
          <Segmented<Appearance>
            value={s.appearance}
            onChange={(v) => save({ appearance: v })}
            options={[
              { value: 'light', label: '明亮' },
              { value: 'dark', label: '黑暗' },
              { value: 'system', label: '系统' }
            ]}
          />
        </Row>
        <Row title="登录时启动应用" description={IS_MAC ? '开机自动在菜单栏运行。' : '开机自动在托盘运行。'}>
          <Switch label="登录时启动应用" checked={s.launchAtLogin} onChange={(v) => save({ launchAtLogin: v })} />
        </Row>
        <Row title="常驻浮条" description="底部常驻浮条，关闭后仅录音时显示。">
          <Switch label="常驻浮条" checked={s.showIdleBar} onChange={(v) => save({ showIdleBar: v })} />
        </Row>
        <Row title="粘贴失败提示" description="未能自动粘贴时弹出复制卡片。">
          <Switch label="粘贴失败提示" checked={s.pasteMissedAlert} onChange={(v) => save({ pasteMissedAlert: v })} />
        </Row>
        <Row title="自动检查更新" description={IS_MAC ? '有新版本时在「关于」提醒。' : '后台下载更新，重启生效。'}>
          <Switch label="自动检查更新" checked={s.autoUpdate} onChange={(v) => save({ autoUpdate: v })} />
        </Row>
      </Section>
      <MicModal
        open={micOpen}
        current={s.microphoneId}
        onClose={() => setMicOpen(false)}
        onSave={(id) => {
          setMicOpen(false)
          void save({ microphoneId: id }, '麦克风已更新')
        }}
      />
    </div>
  )
}

const BAILIAN_KEYS_URL = 'https://bailian.console.aliyun.com/?tab=model#/api-key'
const SILICONFLOW_KEYS_URL = 'https://cloud.siliconflow.cn/account/ak'

const ASR_HINT: Record<AsrEngine, string> = {
  local: '离线识别，约占 300MB 内存。',
  bailian: '国内直连，按时长计费。',
  siliconflow: '云端识别，不占本机内存。',
  groq: '英文更准，需代理。'
}

const GROQ_MODEL_NAMES: Record<string, string> = {
  'qwen/qwen3.8-27b': 'Qwen 3.8 27B',
  'openai/gpt-oss-120b': 'GPT-OSS 120B'
}

// One saved OpenAI-compatible refine service card: stays preserved when adding or switching others.
function SavedCustomCard({
  svc,
  active,
  open,
  onActivate,
  onToggle,
  save
}: {
  svc: CustomServicePublic
  active: boolean
  open: boolean
  onActivate: () => void
  onToggle: () => void
  save: Save
}) {
  const known = serviceOf(svc.baseUrl)
  const title = customServiceTitle(svc.baseUrl)
  const [url, setUrl] = useState(svc.baseUrl)
  useEffect(() => setUrl(svc.baseUrl), [svc.baseUrl])
  const [models, setModels] = useModelList(svc.baseUrl, svc.hasKey, svc.id)

  useEffect(() => {
    if (!svc.hasKey || svc.model || !models) return
    const picked = pickModel(known, models)
    if (picked) void save({ upsertCustomService: { id: svc.id, model: picked } })
  }, [models, svc.id, svc.hasKey, svc.model])

  const ready = Boolean(svc.baseUrl && svc.hasKey && svc.model)
  const status: 'primary' | 'backup' | 'off' = active ? (ready ? 'primary' : 'off') : ready ? 'backup' : 'off'
  const summary = ready ? svc.model : svc.hasKey ? '待选择模型' : '待填写 API key'
  const effectiveUrl = known ? known.baseUrl : url.trim()

  return (
    <ProviderCard title={title} summary={summary} status={status} active={active} open={open} onActivate={onActivate} onToggle={onToggle}>
      {!known && (
        <Row title="接口地址" description="以 /v1 结尾" top>
          <input
            class="field wide"
            type="url"
            spellcheck={false}
            value={url}
            placeholder="https://…/v1"
            onInput={(e) => setUrl(e.currentTarget.value)}
            onBlur={() => {
              const clean = url.trim().replace(/\/+$/, '')
              if (clean && clean !== svc.baseUrl)
                void save({ upsertCustomService: { id: svc.id, baseUrl: clean } }, '服务地址已保存')
            }}
          />
        </Row>
      )}
      <Row
        title="API key"
        description={
          known && (
            <a class="link no-gap" onClick={() => void window.rea.openExternal(known.keysUrl)}>
              去 {known.name} 申请 ↗
            </a>
          )
        }
        top
      >
        <KeyField
          placeholder="粘贴 API key"
          source={svc.keySource}
          stateLabel={svc.reusesBailianKey ? '已复用百炼 key' : undefined}
          saved={svc.hasKey}
          test={async (k) => {
            const res = await window.rea.testCustom(effectiveUrl, k, svc.id)
            if (res.models) setModels(res.models)
            return res
          }}
          onSaved={(k, list) => {
            const picked = !svc.model && list ? pickModel(known, list) : undefined
            return save({ upsertCustomService: { id: svc.id, baseUrl: effectiveUrl, apiKey: k, ...(picked ? { model: picked } : {}) } })
          }}
          onClear={() => save({ upsertCustomService: { id: svc.id, apiKey: '' } }, `已清除 ${title} key`)}
        />
      </Row>
      <Row title="润色模型" description="不建议选推理模型" top>
        <ModelPicker
          value={svc.model}
          models={models ?? []}
          onChange={(m) => save({ upsertCustomService: { id: svc.id, model: m } }, m ? '模型已保存' : undefined)}
        />
      </Row>
      <Row title="测试效果" top>
        <TryRefine provider="custom" serviceId={svc.id} disabled={!ready} />
      </Row>
      <div class="provider-foot">
        <button
          type="button"
          class="key-clear"
          onClick={() => void save({ removeCustomServiceId: svc.id }, `已移除 ${title}`)}
        >
          移除此服务
        </button>
      </div>
    </ProviderCard>
  )
}

// Inline card to add a new OpenAI-compatible refine service without wiping any existing ones.
function AddCustomServiceCard({
  s,
  open,
  standalone,
  onToggle,
  onAdded,
  onJumpExisting,
  onCancel,
  save
}: {
  s: PublicSettings
  open: boolean
  standalone: boolean
  onToggle: () => void
  onAdded: (id: string) => void
  onJumpExisting: (id: string) => void
  onCancel: () => void
  save: Save
}) {
  const addedPresetIds = s.customServices.map((c) => serviceOf(c.baseUrl)?.id).filter((x): x is string => Boolean(x))
  const defaultPreset = AI_SERVICES.find((x) => !addedPresetIds.includes(x.id))?.id ?? OTHER_SERVICE
  const [picked, setPicked] = useState(defaultPreset)
  const [url, setUrl] = useState('')
  const [reusing, setReusing] = useState(false)
  const [reuseErr, setReuseErr] = useState('')

  useEffect(() => {
    if (open) {
      setPicked(AI_SERVICES.find((x) => !addedPresetIds.includes(x.id))?.id ?? OTHER_SERVICE)
      setUrl('')
      setReuseErr('')
    }
  }, [open])

  const preset = AI_SERVICES.find((x) => x.id === picked) ?? null
  const baseUrl = preset ? preset.baseUrl : url.trim()
  const canReuseBailian = picked === 'qwen' && s.hasBailianKey && !s.bailianReusesCustomKey

  const choose = (next: string) => {
    setReuseErr('')
    const existing = s.customServices.find((c) => serviceOf(c.baseUrl)?.id === next)
    if (existing) return onJumpExisting(existing.id)
    setPicked(next)
    setUrl('')
  }

  const reuseBailianAndAdd = async () => {
    if (!preset) return
    setReusing(true)
    setReuseErr('')
    try {
      const res = await window.rea.testCustom(preset.baseUrl)
      if (!res.ok) {
        setReuseErr(res.message)
        return
      }
      const model = pickModel(preset, res.models ?? [])
      const id = serviceIdForUrl(preset.baseUrl, s.customServices.map((c) => c.id))
      await save({ upsertCustomService: { id, baseUrl: preset.baseUrl, model } }, `已添加 ${preset.name}`)
      onAdded(id)
    } finally {
      setReusing(false)
    }
  }

  const fields = (
    <>
      <Row title="服务商">
        <ServiceSelect value={picked} addedIds={addedPresetIds} onChange={choose} />
      </Row>
      {!preset && (
        <Row title="接口地址" description="以 /v1 结尾" top>
          <input
            class="field wide"
            type="url"
            spellcheck={false}
            value={url}
            placeholder="https://…/v1"
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
        </Row>
      )}
      {canReuseBailian && (
        <Row title="复用百炼 API key" description={reuseErr || '已保存百炼 key，可直接复用'}>
          <Button variant="primary" loading={reusing} onClick={() => void reuseBailianAndAdd()}>
            直接复用
          </Button>
        </Row>
      )}
      <Row
        title="API key"
        description={
          preset && (
            <a class="link no-gap" onClick={() => void window.rea.openExternal(preset.keysUrl)}>
              去 {preset.name} 申请 ↗
            </a>
          )
        }
        top
      >
        <KeyField
          placeholder="粘贴 API key"
          source="none"
          saved={false}
          test={(k) => window.rea.testCustom(baseUrl, k)}
          onSaved={async (k, list) => {
            const model = list ? pickModel(preset, list) : ''
            const id = serviceIdForUrl(baseUrl, s.customServices.map((c) => c.id))
            await save({ upsertCustomService: { id, baseUrl, apiKey: k, model } }, `已添加 ${customServiceTitle(baseUrl)}`)
            onAdded(id)
          }}
        />
      </Row>
      {standalone && (
        <div class="provider-foot">
          <button type="button" class="key-clear" onClick={onCancel}>
            取消
          </button>
        </div>
      )}
    </>
  )

  if (standalone) {
    return (
      <div class="provider-card open">
        <div class="provider-head" onClick={onCancel}>
          <div class="provider-info">
            <div class="provider-title-row">
              <span class="provider-name">添加 AI 服务</span>
            </div>
            <span class="provider-meta">DeepSeek、通义千问、Kimi、OpenAI 等</span>
          </div>
          <Icon name="chevron" size={16} class="provider-chevron" />
        </div>
        <div class="provider-body">{fields}</div>
      </div>
    )
  }

  return (
    <ProviderCard
      title="其他 AI 服务"
      summary="DeepSeek、通义千问、Kimi、OpenAI 等"
      status="off"
      active={false}
      open={open}
      onActivate={onToggle}
      onToggle={onToggle}
    >
      {fields}
    </ProviderCard>
  )
}

// Collapsible radio card for one refine provider: click the radio to make it primary,
// click the header to inspect/edit it (including the fallback) without switching primary.
function ProviderCard({
  title,
  summary,
  status,
  active,
  open,
  onActivate,
  onToggle,
  children
}: {
  title: string
  summary: string
  status: 'primary' | 'backup' | 'off'
  active: boolean
  open: boolean
  onActivate: () => void
  onToggle: () => void
  children: ComponentChildren
}) {
  const tag = status === 'primary' ? '主用' : status === 'backup' ? '备用' : '未配置'
  return (
    <div class={`provider-card${active ? ' active' : ''}${open ? ' open' : ''}`}>
      <div class="provider-head" onClick={onToggle}>
        <button
          type="button"
          role="radio"
          aria-checked={active}
          aria-label={`设 ${title} 为主用`}
          class={`provider-radio${active ? ' on' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            onActivate()
          }}
        />
        <div class="provider-info">
          <div class="provider-title-row">
            <span class="provider-name">{title}</span>
            <span class={`provider-tag ${status}`}>{tag}</span>
          </div>
          <span class="provider-meta">{summary}</span>
        </div>
        <Icon name="chevron" size={16} class="provider-chevron" />
      </div>
      {open && <div class="provider-body">{children}</div>}
    </div>
  )
}

// Added to the end of the refine prompt; the built-in rules stay in place, so a
// note can't break the output format and later prompt fixes still reach everyone.
function RefineNotes({ value, save }: { value: string; save: Save }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <textarea
      class="field refine-notes"
      maxLength={500}
      value={text}
      placeholder={'比如：\n英文术语保持原样，不要翻译\n结尾不要加句号'}
      onInput={(e) => setText(e.currentTarget.value)}
      onBlur={() => text.trim() !== value && save({ refineNotes: text }, text.trim() ? '整理要求已保存' : '已清空整理要求')}
    />
  )
}

function ModelsPage({ s, save }: { s: PublicSettings; save: Save }) {
  const [open, setOpen] = useState<string | null>(s.activeRefineId)
  const [adding, setAdding] = useState(false)
  const prevActive = useRef(s.activeRefineId)
  useEffect(() => {
    if (s.activeRefineId !== prevActive.current) {
      prevActive.current = s.activeRefineId
      setOpen(s.activeRefineId)
    }
  }, [s.activeRefineId])

  const activate = (id: string) => {
    if (s.activeRefineId !== id) void save({ activeRefineId: id })
    setAdding(false)
    setOpen(id)
  }
  const toggle = (id: string) => {
    setAdding(false)
    setOpen((cur) => (cur === id ? null : id))
  }

  const groqStatus = s.activeRefineId === 'groq' ? (s.hasApiKey ? 'primary' : 'off') : s.hasApiKey ? 'backup' : 'off'
  const groqSummary = s.hasApiKey ? `${GROQ_MODEL_NAMES[s.refineModel] ?? s.refineModel} · 免费，最快` : '免费，最快，需代理'

  const onAsrChange = (engine: AsrEngine) => {
    void save({ asrEngine: engine })
    if (engine === 'groq' && !s.hasApiKey) setOpen('groq')
  }

  return (
    <div class="set-page models-page">
      <h2 class="set-title">模型服务</h2>

      <Section icon="mic" title="语音识别">
        <Row
          title="识别引擎"
          description={
            <>
              {ASR_HINT[s.asrEngine]}
              {s.asrEngine !== 'bailian' && s.bailianKeySource === 'settings' && (
                <span class="inline-key-note">
                  已存阿里云百炼 key
                  <span class="key-sep" aria-hidden="true">
                    ·
                  </span>
                  <button type="button" class="key-clear" onClick={() => void save({ bailianKey: '' }, '已清除阿里云百炼 key')}>
                    清除
                  </button>
                </span>
              )}
              {s.asrEngine !== 'siliconflow' && s.siliconflowKeySource === 'settings' && (
                <span class="inline-key-note">
                  已存硅基流动 key
                  <span class="key-sep" aria-hidden="true">
                    ·
                  </span>
                  <button type="button" class="key-clear" onClick={() => void save({ siliconflowKey: '' }, '已清除硅基流动 key')}>
                    清除
                  </button>
                </span>
              )}
            </>
          }
        >
          <select class="field select asr-engine-select" value={s.asrEngine} onChange={(e) => onAsrChange(e.currentTarget.value as AsrEngine)}>
            <option value="local">本机 SenseVoice（离线免费）</option>
            <option value="bailian">阿里云百炼（实时流式）</option>
            <option value="siliconflow">硅基流动（云端免费）</option>
            <option value="groq">Groq Whisper</option>
          </select>
        </Row>
        {s.asrEngine === 'bailian' && (
          <div class="inline-subcard">
            <Row title="识别模型">
              <select
                class="field select"
                value={s.bailianModel}
                onChange={(e) => void save({ bailianModel: e.currentTarget.value as BailianAsrModel })}
              >
                <option value="fun-asr-realtime">Fun-ASR 实时（推荐）</option>
                <option value="paraformer-realtime-v2">Paraformer v2（更省）</option>
              </select>
            </Row>
            <Row
              title="API key"
              description={
                <a class="link no-gap" onClick={() => void window.rea.openExternal(BAILIAN_KEYS_URL)}>
                  去百炼申请 ↗
                </a>
              }
              top
            >
              <KeyField
                placeholder="粘贴百炼 API key"
                source={s.bailianKeySource}
                stateLabel={s.bailianReusesCustomKey ? '已复用通义千问 key' : undefined}
                saved={s.hasBailianKey}
                test={(k) => window.rea.testBailian(k, s.bailianModel)}
                onSaved={(k) => save({ bailianKey: k })}
                onClear={() => save({ bailianKey: '' }, '已清除阿里云百炼 key')}
              />
            </Row>
          </div>
        )}
        {s.asrEngine === 'siliconflow' && (
          <div class="inline-subcard">
            <Row
              title="API key"
              description={
                <a class="link no-gap" onClick={() => void window.rea.openExternal(SILICONFLOW_KEYS_URL)}>
                  去硅基流动申请 ↗
                </a>
              }
              top
            >
              <KeyField
                placeholder="粘贴 API key"
                source={s.siliconflowKeySource}
                saved={s.hasSiliconflowKey}
                test={(k) => window.rea.testSiliconflow(k)}
                onSaved={(k) => save({ siliconflowKey: k })}
                onClear={() => save({ siliconflowKey: '' }, '已清除硅基流动 key')}
              />
            </Row>
          </div>
        )}
        {s.hasApiKey && (s.asrEngine === 'local' || s.asrEngine === 'siliconflow') && (
          <Row title="用 Groq 校对英文" description="用 Whisper 辅助校对英文。">
            <Switch label="用 Groq 校对英文" checked={s.whisperReference} onChange={(v) => save({ whisperReference: v })} />
          </Row>
        )}
      </Section>

      <Section icon="sparkle" title="文字润色" note="主用失败时自动切到备用">
        <div class="provider-list" role="radiogroup" aria-label="润色服务">
          <ProviderCard
            title="Groq"
            summary={groqSummary}
            status={groqStatus}
            active={s.activeRefineId === 'groq'}
            open={open === 'groq'}
            onActivate={() => activate('groq')}
            onToggle={() => toggle('groq')}
          >
            <Row
              title="API key"
              description={
                <a class="link no-gap" onClick={() => void window.rea.openExternal(GROQ_KEYS_URL)}>
                  去 Groq 申请 ↗
                </a>
              }
              top
            >
              <KeyField
                placeholder="粘贴 Groq key"
                source={s.apiKeySource}
                saved={s.hasApiKey}
                test={(k) => window.rea.testConnection(k)}
                onSaved={(k) => save({ apiKey: k })}
                onClear={() => save({ apiKey: '' }, '已清除 Groq key')}
              />
            </Row>
            <Row title="润色模型">
              <select class="field select" value={s.refineModel} onChange={(e) => save({ refineModel: e.currentTarget.value })}>
                <option value="qwen/qwen3.8-27b">Qwen 3.8 27B（推荐）</option>
                <option value="openai/gpt-oss-120b">GPT-OSS 120B（更稳）</option>
              </select>
            </Row>
            <Row title="测试效果" top>
              <TryRefine provider="groq" disabled={!s.hasApiKey} />
            </Row>
          </ProviderCard>

          {s.customServices.map((svc) => (
            <SavedCustomCard
              key={svc.id}
              svc={svc}
              active={s.activeRefineId === svc.id}
              open={open === svc.id}
              onActivate={() => activate(svc.id)}
              onToggle={() => toggle(svc.id)}
              save={save}
            />
          ))}

          {s.customServices.length === 0 ? (
            <AddCustomServiceCard
              s={s}
              open={open === 'add-new'}
              standalone={false}
              onToggle={() => toggle('add-new')}
              onAdded={(id) => {
                setAdding(false)
                setOpen(id)
              }}
              onJumpExisting={(id) => {
                setAdding(false)
                setOpen(id)
              }}
              onCancel={() => setOpen(null)}
              save={save}
            />
          ) : adding ? (
            <AddCustomServiceCard
              s={s}
              open={adding}
              standalone
              onToggle={() => setAdding((v) => !v)}
              onAdded={(id) => {
                setAdding(false)
                setOpen(id)
              }}
              onJumpExisting={(id) => {
                setAdding(false)
                setOpen(id)
              }}
              onCancel={() => setAdding(false)}
              save={save}
            />
          ) : (
            <button
              type="button"
              class="add-provider-btn"
              onClick={() => {
                setOpen(null)
                setAdding(true)
              }}
            >
              + 添加 AI 服务
            </button>
          )}
        </div>
      </Section>

      <Section icon="edit" title="整理要求" note="优先于默认风格">
        <div class="notes-wrap">
          <RefineNotes value={s.refineNotes} save={save} />
        </div>
      </Section>
    </div>
  )
}

const RELEASES_URL = 'https://github.com/PPory/saydra/releases/latest'

export const hasUpdate = (u: UpdateState) => u.kind === 'ready' || u.kind === 'available'

// Version line plus what the updater is doing, with the one button that moves it on.
function UpdateRow({ version, update }: { version: string; update: UpdateState }) {
  const status: Record<UpdateState['kind'], string> = {
    idle: '',
    checking: '正在检查更新…',
    latest: '已是最新版本',
    available: `新版本 ${'version' in update ? update.version : ''} 可以下载了`,
    downloading: `正在下载新版本 ${'version' in update ? update.version : ''}（${update.kind === 'downloading' ? update.percent : 0}%）`,
    ready: `新版本 ${'version' in update ? update.version : ''} 已就绪，重启即可更新`,
    installing: `正在更新到 ${'version' in update ? update.version : ''}，安装完会自动重新打开`,
    error: update.kind === 'error' ? update.message : ''
  }
  const text = status[update.kind]
  const download = (label: string, variant: 'primary' | 'outline') => (
    <Button variant={variant} onClick={() => void window.rea.openExternal(RELEASES_URL)}>
      {label}
    </Button>
  )
  return (
    <Row title="版本" description={text ? `${version} · ${text}` : version}>
      {(update.kind === 'ready' || update.kind === 'installing') && (
        <Button variant="primary" loading={update.kind === 'installing'} onClick={() => void window.rea.updateInstall()}>
          重启更新
        </Button>
      )}
      {update.kind === 'available' && download('去下载', 'primary')}
      {update.kind === 'error' && download('去下载页', 'outline')}
      {['idle', 'latest', 'checking', 'error'].includes(update.kind) && (
        <Button variant="outline" loading={update.kind === 'checking'} onClick={() => void window.rea.updateCheck()}>
          {update.kind === 'error' ? '重试' : '检查更新'}
        </Button>
      )}
    </Row>
  )
}

function UpdateNotes({ title, notes }: { title: string; notes: string[] }) {
  return (
    <div class="update-notes">
      <span class="update-notes-title">{title}</span>
      <ul>
        {notes.map((n) => (
          <li>{n}</li>
        ))}
      </ul>
    </div>
  )
}

function AboutPage({ update, s, save }: { update: UpdateState; s: PublicSettings | null; save: Save }) {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => void window.rea.appInfo().then(setInfo), [])
  const copyDiagnostics = async () => {
    await window.rea.copyDiagnostics()
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div class="set-page">
      <h2 class="set-title">关于</h2>
      <Section icon="info" title="Saydra">
        <UpdateRow version={info?.version ?? ''} update={update} />
        {'notes' in update && update.notes.length > 0 ? (
          <UpdateNotes title={`${update.version} 更新了这些`} notes={update.notes} />
        ) : (
          info && info.whatsNew.length > 0 && <UpdateNotes title={`这一版（${info.version}）更新了这些`} notes={info.whatsNew} />
        )}
        <Row title="怎么用" description="按住快捷键说话，松开自动粘贴；轻按免提，Esc 取消。" />
        <Row title="隐私" description="录音和历史仅存本机；云端识别和润色仅发往你配置的服务。" />
        {s && (
          <Row title="保存录音用于对比" description="另存录音到本机，用于对比识别效果。">
            <Switch label="保存录音" checked={s.saveRecordings} onChange={(v) => save({ saveRecordings: v })} />
          </Row>
        )}
        <Row title="诊断信息" description="复制耗时与设置日志（不含内容和 key）。">
          <Button variant="outline" onClick={() => void copyDiagnostics()}>
            {copied ? '✓ 已复制' : '复制'}
          </Button>
        </Row>
        <Row title="数据位置" description={info?.dataDir ?? ''}>
          <Button variant="outline" onClick={() => void window.rea.openDataDir()}>
            打开
          </Button>
        </Row>
      </Section>
    </div>
  )
}

export function SettingsModal({
  page,
  update,
  onPage,
  onClose
}: {
  page: SettingsPage
  update: UpdateState
  onPage: (p: SettingsPage) => void
  onClose: () => void
}) {
  const [s, save] = useSettingsState()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.scrim .scrim') && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="settings-modal" role="dialog" aria-modal="true" aria-label="设置">
        <nav class="settings-menu">
          {MENU.map((m) => (
            <button type="button" class={`nav-item${m.key === page ? ' on' : ''}`} onClick={() => onPage(m.key)}>
              <Icon name={m.icon} />
              <span>{m.label}</span>
              {m.key === 'about' && hasUpdate(update) && <span class="nav-dot" aria-label="有新版本" />}
            </button>
          ))}
        </nav>
        <div class="settings-pane">
          {s && page === 'settings' && <GeneralPage s={s} save={save} />}
          {s && page === 'models' && <ModelsPage s={s} save={save} />}
          {page === 'about' && <AboutPage update={update} s={s} save={save} />}
        </div>
        <IconButton class="modal-close" icon="close" label="关闭" onClick={onClose} />
      </div>
    </div>
  )
}
