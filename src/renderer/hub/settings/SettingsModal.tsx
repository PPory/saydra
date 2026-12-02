// Settings dialog over the hub: 设置, 模型服务, 关于.
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { AppInfo, Appearance, UpdateState } from '../../../shared/hub'
import { IS_MAC, type Shortcut, type ShortcutBindings } from '../../../shared/keys'
import type { AsrEngine, PublicSettings, RefineProvider } from '../../../shared/types'
import { Button, Icon, IconButton, Segmented, Switch, type IconName } from '../ui'
import { MicModal, Row, Section, ShortcutInput, TranslationLanguages } from './Controls'
import { GROQ_KEYS_URL, KeyField, ModelPicker, ServiceSelect, TryRefine, useCustomService, useSettingsState, type Save } from './ModelService'
import { serviceOf } from '../../../shared/ai-services'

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
        <Row title="语音输入" description="按住说话。轻按一下进入免提模式，再按一下结束。" top>
          <ShortcutInput target="dictate" value={s.shortcuts.dictate} canDisable={false} onChange={setShortcut('dictate')} />
        </Row>
        <Row title="翻译" description="按下开始和停止翻译。" top>
          <ShortcutInput target="translate" value={s.shortcuts.translate} canDisable onChange={setShortcut('translate')} />
        </Row>
        <Row title="改写选中文字" description="选中文字后说出指令来改写它，也可以问关于它的问题。" top>
          <ShortcutInput target="ask" value={s.shortcuts.ask} canDisable onChange={setShortcut('ask')} />
        </Row>
        <Row title="粘贴上一次转录" description="把最近一次的转录再粘贴一遍。" top>
          <ShortcutInput target="pasteLast" value={s.shortcuts.pasteLast} canDisable onChange={setShortcut('pasteLast')} />
        </Row>
      </Section>
      <Section icon="translate" title="语言">
        <Row title="翻译目标" description="在翻译模式中最多选择3种目标语言进行听写。录音时可以在浮条上切换。" top>
          <TranslationLanguages
            value={s.translationLanguages}
            onChange={(codes) => save({ translationLanguages: codes }, '翻译目标已更新')}
          />
        </Row>
      </Section>
      <Section icon="volume" title="音频">
        <Row title="麦克风" description="选择您首选的麦克风，以便 Saydra 捕捉您的声音。">
          <Button variant="outline" class="mic-button" onClick={() => setMicOpen(true)}>
            <span>{micName}</span>
            <Icon name="chevron" />
          </Button>
        </Row>
        <Row title="交互声音" description="为开始/停止等关键操作播放声音。">
          <Switch label="交互声音" checked={s.interactionSounds} onChange={(v) => save({ interactionSounds: v })} />
        </Row>
        <Row title="语音输入时静音" description="在语音输入时自动静音其他活动音频。">
          <Switch label="语音输入时静音" checked={s.muteWhileDictating} onChange={(v) => save({ muteWhileDictating: v })} />
        </Row>
        <Row
          title="流式输出"
          description={
            s.asrEngine !== 'local'
              ? '说话时在浮条上方实时显示整理过的文字。仅在「模型服务 → 语音识别」选本地识别时可用。'
              : !s.hasApiKey && s.hasCustomKey
                ? '说话时在浮条上方实时显示整理过的文字，说完再完整润色后粘贴。未配置 Groq 时，每说完一句会调用一次当前 AI 服务。'
                : '说话时在浮条上方实时显示整理过的文字，说完再完整润色后粘贴。'
          }
        >
          <Switch
            label="流式输出"
            checked={s.livePreview && s.asrEngine === 'local'}
            disabled={s.asrEngine !== 'local'}
            onChange={(v) => save({ livePreview: v })}
          />
        </Row>
      </Section>
      <Section icon="system" title="常规">
        <Row title="外观" description="选择明亮模式或黑暗模式。">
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
        <Row
          title="登录时启动应用"
          description={`当您的计算机启动时自动打开 Saydra（在${IS_MAC ? '菜单栏' : '托盘'}里安静运行）。`}
        >
          <Switch label="登录时启动应用" checked={s.launchAtLogin} onChange={(v) => save({ launchAtLogin: v })} />
        </Row>
        <Row title="常驻浮条" description="在屏幕底部常驻语音浮条，点一下即可开始说话。关闭后只在说话时出现。">
          <Switch label="常驻浮条" checked={s.showIdleBar} onChange={(v) => save({ showIdleBar: v })} />
        </Row>
        <Row title="粘贴失败提示" description="没粘贴进输入框时弹出复制卡片，10 秒后自动消失。">
          <Switch label="粘贴失败提示" checked={s.pasteMissedAlert} onChange={(v) => save({ pasteMissedAlert: v })} />
        </Row>
        <Row
          title="自动检查更新"
          description={IS_MAC ? '有新版本时在「关于」里提醒你去下载。' : '有新版本时在后台下载好，重启 Saydra 即可更新。'}
        >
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

const SILICONFLOW_KEYS_URL = 'https://cloud.siliconflow.cn/account/ak'

const ASR_HINT: Record<AsrEngine, string> = {
  local: '本机识别，不上传录音，约占 300MB 内存。',
  siliconflow: '云端同款模型，不占内存；切回本机需重启释放。',
  groq: '英文准、中文错字较多，需要代理。'
}

const GROQ_MODEL_NAMES: Record<string, string> = {
  'qwen/qwen3.8-27b': 'Qwen 3.8 27B',
  'openai/gpt-oss-120b': 'GPT-OSS 120B'
}

function customServiceTitle(baseUrl: string): string {
  const known = serviceOf(baseUrl)
  if (known) return known.name
  try {
    if (baseUrl) return new URL(baseUrl).hostname
  } catch {}
  return '其他 AI 服务'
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
  const custom = useCustomService(s, save)
  const [open, setOpen] = useState<RefineProvider | null>(s.refineProvider)
  const prevProvider = useRef(s.refineProvider)
  useEffect(() => {
    if (s.refineProvider !== prevProvider.current) {
      prevProvider.current = s.refineProvider
      setOpen(s.refineProvider)
    }
  }, [s.refineProvider])

  const activate = (p: RefineProvider) => {
    if (s.refineProvider !== p) void save({ refineProvider: p })
    setOpen(p)
  }
  const toggle = (p: RefineProvider) => setOpen((cur) => (cur === p ? null : p))

  const groqStatus = s.refineProvider === 'groq' ? (s.hasApiKey ? 'primary' : 'off') : s.hasApiKey ? 'backup' : 'off'
  const customStatus = s.refineProvider === 'custom' ? (custom.ready ? 'primary' : 'off') : custom.ready ? 'backup' : 'off'
  const groqSummary = s.hasApiKey ? `${GROQ_MODEL_NAMES[s.refineModel] ?? s.refineModel} · 免费，最快` : '免费，最快，需代理'
  const customTitle = customServiceTitle(s.customBaseUrl)
  const customSummary = custom.ready
    ? s.customModel
    : s.hasCustomKey
      ? '待选择模型'
      : 'DeepSeek、通义千问、Kimi、OpenAI 等'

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
          <select class="field select" value={s.asrEngine} onChange={(e) => onAsrChange(e.currentTarget.value as AsrEngine)}>
            <option value="local">本机 SenseVoice（推荐）</option>
            <option value="siliconflow">硅基流动（免费，省内存）</option>
            <option value="groq">Groq Whisper</option>
          </select>
        </Row>
        {s.asrEngine === 'siliconflow' && (
          <div class="inline-subcard">
            <Row
              title="硅基流动 API key"
              description={
                <>
                  免费，国内直连。
                  <a class="link" onClick={() => void window.rea.openExternal(SILICONFLOW_KEYS_URL)}>
                    去申请 ↗
                  </a>
                </>
              }
              top
            >
              <KeyField
                placeholder="sk-…  粘贴硅基流动 key"
                source={s.siliconflowKeySource}
                saved={s.hasSiliconflowKey}
                test={(k) => window.rea.testSiliconflow(k)}
                onSaved={(k) => save({ siliconflowKey: k })}
                onClear={() => save({ siliconflowKey: '' }, '已清除硅基流动 key')}
              />
            </Row>
          </div>
        )}
        {s.hasApiKey && s.asrEngine !== 'groq' && (
          <Row title="用 Groq 校对英文" description="用 Whisper 辅助校对英文词，关闭后录音不发 Groq。">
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
            active={s.refineProvider === 'groq'}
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
                placeholder="gsk_…  粘贴 Groq key"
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

          <ProviderCard
            title={customTitle}
            summary={customSummary}
            status={customStatus}
            active={s.refineProvider === 'custom'}
            open={open === 'custom'}
            onActivate={() => activate('custom')}
            onToggle={() => toggle('custom')}
          >
            <Row title="服务商" description={s.hasCustomKey ? '切换会清空原 key。' : undefined}>
              <ServiceSelect value={custom.id} onChange={custom.choose} />
            </Row>
            {!custom.service && (
              <Row title="接口地址" description="OpenAI 兼容地址，通常以 /v1 结尾。" top>
                <input
                  class="field wide"
                  type="url"
                  spellcheck={false}
                  value={custom.url}
                  placeholder="https://…/v1"
                  onInput={(e) => custom.setUrl(e.currentTarget.value)}
                  onBlur={custom.saveUrl}
                />
              </Row>
            )}
            <Row
              title="API key"
              description={
                custom.service && (
                  <a class="link no-gap" onClick={() => void window.rea.openExternal(custom.service!.keysUrl)}>
                    去 {custom.service.name} 申请 ↗
                  </a>
                )
              }
              top
            >
              <KeyField
                placeholder="粘贴 API key"
                source={s.customKeySource}
                saved={s.hasCustomKey}
                test={async (k) => {
                  const res = await window.rea.testCustom(custom.baseUrl, k)
                  if (res.models) custom.setModels(res.models)
                  return res
                }}
                onSaved={(k) => save({ customApiKey: k, customBaseUrl: custom.baseUrl })}
                onClear={() => save({ customApiKey: '' }, '已清除 API key')}
              />
            </Row>
            <Row title="润色模型" description="推理模型（reasoner / thinking）会明显变慢。" top>
              <ModelPicker value={s.customModel} models={custom.models} onChange={(m) => save({ customModel: m }, m ? '模型已保存' : undefined)} />
            </Row>
            <Row title="测试效果" top>
              <TryRefine provider="custom" disabled={!custom.ready} />
            </Row>
          </ProviderCard>
        </div>
      </Section>

      <Section icon="edit" title="整理要求" note="和默认风格冲突时以这里为准">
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
        <Row
          title="怎么用"
          description="在任何输入框里按住快捷键说话，松开后整理好的文字自动出现在光标处；轻按一下进入免提，再按一下结束，Esc 取消。"
        />
        <Row
          title="隐私"
          description="录音和历史只存在本机。识别默认在本机完成；选了云端识别，或开启了「用 Groq 校对英文」时，录音会发给对应的服务。润色把转写文字发给你配置的服务。检查更新只连接 GitHub。"
        />
        {s && (
          <Row title="保存录音用于对比" description="另存每次口述的音频到本机，用于对比不同识别模型的效果。">
            <Switch label="保存录音" checked={s.saveRecordings} onChange={(v) => save({ saveRecordings: v })} />
          </Row>
        )}
        <Row title="诊断信息" description="觉得慢或出错时，复制后发给开发者。只有耗时和设置，不含你说的话和 key。">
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
