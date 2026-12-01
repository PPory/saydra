// Scene detection: multi-module apps (Feishu/DingTalk, terminals), dedicated apps,
// and browser tab titles. Usage: npm run test:scene
import { detectScene } from '../src/main/prompts'
import type { Scene } from '../src/shared/types'

const cases: [string, string, string, Scene][] = [
  // Suite apps: docs / mail must win over chat inside the same executable
  ['Feishu chat', 'Feishu.exe', '张三', 'chat'],
  ['Feishu desktop cloud doc', 'Feishu.exe', 'Q4 规划 - 飞书云文档', 'document'],
  ['Feishu desktop doc', 'Feishu.exe', '接口设计 - 飞书文档', 'document'],
  ['Feishu wiki', 'Lark.exe', '团队知识库', 'document'],
  ['Feishu base', '飞书.app', '需求排期 - 多维表格', 'document'],
  ['Feishu mail', 'Feishu.exe', '收件箱 - 飞书邮箱', 'email'],
  ['DingTalk chat', 'DingTalk.exe', '项目沟通群', 'chat'],
  ['DingTalk doc', 'DingTalk.exe', '需求评审 - 钉钉文档', 'document'],
  // Terminals: AI coding agents vs normal shell
  ['Windows Terminal running Claude Code', 'WindowsTerminal.exe', '✳ Claude Code', 'ai'],
  ['Windows Terminal running Codex', 'wt.exe', 'codex — saydra', 'ai'],
  ['Windows Terminal running PowerShell', 'WindowsTerminal.exe', 'Windows PowerShell', 'code'],
  ['macOS iTerm running Claude', 'iTerm2.app', 'claude (zsh)', 'ai'],
  ['macOS Terminal running git', 'Terminal.app', 'zsh — git status', 'code'],
  // Dedicated apps: titles with AI/doc keywords must not override app identity
  ['WeChat group named Claude Code', 'WeChat.exe', 'Claude Code 交流群', 'chat'],
  ['WeChat group about Feishu Docs', 'WeChat.exe', '飞书文档同步群', 'chat'],
  ['WeCom chat', 'WXWork.exe', '客户支持群', 'chat'],
  ['Word doc about ChatGPT', 'WINWORD.EXE', 'ChatGPT 调研报告.docx', 'document'],
  ['SiYuan notes', 'SiYuan.exe', '周报', 'document'],
  ['New Outlook (Win11)', 'olk.exe', '收件箱 - Outlook', 'email'],
  ['Claude desktop', 'Claude.exe', 'Claude', 'ai'],
  ['Doubao desktop macOS', '豆包.app', '豆包', 'ai'],
  ['Antigravity IDE', 'Antigravity.exe', 'saydra', 'code'],
  ['Trae IDE', 'Trae.exe', 'main.ts', 'code'],
  // Browsers: specific doc/mail tabs before generic brand names
  ['Chrome Feishu Docs', 'chrome.exe', '2026 计划 - 飞书文档 - Google Chrome', 'document'],
  ['Edge DingTalk Docs', 'msedge.exe', '项目纪要 - 钉钉文档', 'document'],
  ['Chrome Feishu chat', 'chrome.exe', '飞书 - 消息', 'chat'],
  ['Chrome Feishu mail', 'chrome.exe', '收件箱 - 飞书邮箱', 'email'],
  ['Chrome Yuque', 'chrome.exe', '语雀 - 知识库', 'document'],
  ['Chrome ChatGPT', 'chrome.exe', 'ChatGPT', 'ai'],
  ['Chrome GitHub', 'chrome.exe', 'PPory/saydra - GitHub', 'code'],
  ['Chrome generic site', 'chrome.exe', '天气预报', 'other']
]

let failed = 0
for (const [name, app, title, expected] of cases) {
  const got = detectScene(app, title)
  const ok = got === expected
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` (expected ${expected}, got ${got})`}`)
}
console.log(`${cases.length - failed}/${cases.length} passed`)
process.exit(failed ? 1 : 0)
