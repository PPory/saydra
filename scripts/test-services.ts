// 其他 AI 服务: which known service an address is, model auto-pick, and multi-service ids/ordering.
// Usage: npm run test:services
import {
  AI_SERVICES,
  customServiceTitle,
  normalizeBaseUrl,
  orderRefineIds,
  pickModel,
  serviceIdForUrl,
  serviceOf
} from '../src/shared/ai-services'

const by = (id: string) => AI_SERVICES.find((s) => s.id === id)!
const deepseek = by('deepseek')
const qwen = by('qwen')
const kimi = by('kimi')
const glm = by('glm')

const cases: [string, unknown, unknown][] = [
  ['preset address', serviceOf('https://api.deepseek.com/v1')?.id, 'deepseek'],
  ['typed with http, no /v1', serviceOf('http://api.deepseek.com')?.id, 'deepseek'],
  ['unknown host', serviceOf('https://cpa.example.com/v1'), null],
  ['no address', serviceOf(''), null],
  ['not a URL', serviceOf('api.deepseek.com'), null],
  ['normalize upgrades preset http and trims trailing slash', normalizeBaseUrl(' http://dashscope.aliyuncs.com/compatible-mode/v1/ '), 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['normalize keeps custom http url intact', normalizeBaseUrl('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080/v1'],
  ['title for preset uses Chinese name', customServiceTitle('https://dashscope.aliyuncs.com/compatible-mode/v1'), '通义千问'],
  ['title for custom uses hostname', customServiceTitle('https://cpa.214007.xyz/v1'), 'cpa.214007.xyz'],
  ['service id for preset reuses preset id', serviceIdForUrl('https://dashscope.aliyuncs.com/compatible-mode/v1', ['qwen']), 'qwen'],
  ['service id for custom uses hostname', serviceIdForUrl('https://cpa.214007.xyz/v1', ['groq']), 'cpa.214007.xyz'],
  ['service id for duplicate custom host gets suffix', serviceIdForUrl('https://cpa.214007.xyz/v2', ['cpa.214007.xyz']), 'cpa.214007.xyz-2'],
  ['orderRefineIds puts active first and keeps all backups', orderRefineIds('qwen', ['groq', 'cpa.214007.xyz', 'qwen']).join(','), 'qwen,groq,cpa.214007.xyz'],
  ['orderRefineIds handles missing active gracefully', orderRefineIds('deleted', ['groq', 'qwen']).join(','), 'groq,qwen'],
  ['preferred first', pickModel(deepseek, ['deepseek-chat', 'deepseek-flash', 'deepseek-reasoner']), 'deepseek-flash'],
  ['next preferred', pickModel(deepseek, ['deepseek-reasoner', 'deepseek-chat']), 'deepseek-chat'],
  ['pattern', pickModel(kimi, ['kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6', 'moonshot-v1-8k']), 'kimi-k2.6'],
  ['pattern takes the newest', pickModel(kimi, ['kimi-k2.6', 'kimi-k2.10', 'kimi-k2.7']), 'kimi-k2.10'],
  ['pattern skips thinking variants', pickModel(glm, ['glm-4.7-flashx-thinking', 'glm-4.7-flash']), 'glm-4.7-flash'],
  ['qwen picks newest qwen3.x-flash over older qwen-flash', pickModel(qwen, ['qwen-flash', 'qwen3.5-flash', 'qwen3.8-flash', 'qwen-plus']), 'qwen3.8-flash'],
  ['nothing fits: user picks', pickModel(deepseek, ['deepseek-reasoner', 'deepseek-v4-pro']), ''],
  ['only one on offer', pickModel(null, ['my-model']), 'my-model'],
  ['no list from a known service', pickModel(deepseek, []), 'deepseek-chat'],
  ['no list from an unknown service', pickModel(null, []), ''],
  ['list not fetched yet', pickModel(deepseek, null), '']
]

let failed = 0
for (const [name, got, want] of cases) {
  const ok = got === want
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
console.log(`\n${cases.length - failed}/${cases.length} passed`)
process.exit(failed ? 1 : 0)
