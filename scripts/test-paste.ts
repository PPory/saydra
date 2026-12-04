// When a paste counts as failed (then the 复制最后的转录 card offers the text),
// and how clipboard snapshots are restored without accidentally wiping the user's clipboard.
// Usage: npm run test:paste
import { pasteLanded, planClipboardRestore, shouldSkipClipboardFormat } from '../src/main/paste-check'
import type { FocusInfo } from '../src/main/platform/helper'

const said = '明天下午四点开会，记得带上周的数据。'
const box = (text: string | undefined, extra: Partial<FocusInfo> = {}): FocusInfo => ({ pid: 100, type: 'Edit', text, ...extra })

const cases: [string, FocusInfo | null, FocusInfo | null, boolean | null][] = [
  ['text box took the paste', box('你好'), box(`你好${said}`), true],
  ['web page with no input focused', box('页面正文', { type: 'Document' }), box('页面正文', { type: 'Document' }), false],
  ['desktop icon focused', { pid: 7, type: 'ListItem' }, { pid: 7, type: 'ListItem' }, false],
  ['empty desktop (FolderView reports Pane)', { pid: 7, type: 'Pane', cls: 'SysListView32' }, { pid: 7, type: 'Pane', cls: 'SysListView32' }, false],
  ['taskbar focused', { pid: 7, type: 'Pane', cls: 'Shell_TrayWnd' }, { pid: 7, type: 'Pane', cls: 'Shell_TrayWnd' }, false],
  ['WeChat: nothing readable', { pid: 9, type: 'Pane', cls: 'Qt51514QWindowIcon' }, { pid: 9, type: 'Pane', cls: 'Qt51514QWindowIcon' }, null],
  ['focus moved to another app', box('a'), box('a', { pid: 200 }), null],
  ['helper unavailable', null, box('a'), null],
  ['long document past the read cap', box('x'.repeat(20000)), box('x'.repeat(20000), { before: `……前文${said}` }), true],
  ['long document past cap without caret context (ValuePattern)', box('x'.repeat(20000)), box('x'.repeat(20000)), null],
  ['long document past cap with non-matching caret context', box('x'.repeat(20000)), box('x'.repeat(20000), { before: '别的文字' }), false],
  ['same text pasted with different spacing', box('x'), box('x', { before: `前文 ${said.slice(0, 5)}\r\n${said.slice(5)}` }), true],
  ['rich editor caret context with zero-width chars', box('x'), box('x', { before: `前文\u200B${said.slice(0, 6)}\u200B${said.slice(6)}` }), true],
  ['box became unreadable after paste', box('a'), { pid: 100, type: 'Edit' }, null],
  ['empty box stayed empty (canvas/hidden textarea or fast Enter)', box(''), box(''), null],
  ['empty Document stayed empty', box('', { type: 'Document' }), box('', { type: 'Document' }), null],
  ['empty non-text control still counts as missed', { pid: 7, type: 'ListItem', text: '' }, { pid: 7, type: 'ListItem', text: '' }, false],
  ['spreadsheet cell (DataItem) with unreadable text', { pid: 8, type: 'DataItem' }, { pid: 8, type: 'DataItem' }, null],
  ['spreadsheet cell (DataItem) took the paste', { pid: 8, type: 'DataItem', text: '旧值' }, { pid: 8, type: 'DataItem', text: said }, true],
  ['replacing identical selected text', box(`你好${said}`, { selection: said }), box(`你好${said}`), true],
  ['focus moved to another control in same app', box('原文', { type: 'Edit' }), box('原文', { type: 'Document' }), null],
  ['control class changed after paste', box('原文', { cls: 'input empty' }), box('原文', { cls: 'input' }), null]
]

let failed = 0
let total = 0
const check = (name: string, ok: boolean, detail = '') => {
  total++
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` (${detail})`}`)
}
for (const [name, before, after, expected] of cases) {
  const got = pasteLanded(before, after, said)
  check(name, got === expected, `expected ${expected}, got ${got}`)
}
check('whitespace-only text is uncertain', pasteLanded(box('a'), box('a'), '   \n') === null)

// Clipboard restore planning
const skip = planClipboardRestore(null)
check('failed snapshot never clears clipboard', skip.kind === 'skip', JSON.stringify(skip))
const empty = planClipboardRestore([])
check('genuinely empty clipboard clears temp text', empty.kind === 'clear', JSON.stringify(empty))
const normal = planClipboardRestore([{ 'text/plain': 'hi', 'electron application/osclipboard;format="DataObject"': 'ole' }])
check(
  'stale OLE formats stripped while keeping real content',
  normal.kind === 'write' && normal.entries.length === 1 && Object.keys(normal.entries[0]).join() === 'text/plain',
  JSON.stringify(normal)
)
const staleOnly = planClipboardRestore([{ 'electron application/osclipboard;format="Ole Private Data"': 'ole' }])
check('stale-only snapshot skips instead of clearing', staleOnly.kind === 'skip', JSON.stringify(staleOnly))

// Slow/unsafe OLE formats skipped before getType(), user-visible formats preserved
check(
  'OLE bookkeeping and heavy COM embedding formats are skipped',
  [
    'electron application/osclipboard;format="DataObject"',
    'electron application/osclipboard;format="Ole Private Data"',
    'electron application/osclipboard;format="Embed Source"',
    'electron application/osclipboard;format="Embedded Object"',
    'electron application/osclipboard;format="Object Descriptor"',
    'electron application/osclipboard;format="Link Source"',
    'electron application/osclipboard;format="Link Source Descriptor"',
    'electron application/osclipboard;format="OwnerLink"',
    'electron application/osclipboard;format="ObjectLink"'
  ].every(shouldSkipClipboardFormat)
)
check(
  'text, html, png, rtf and explorer file formats are preserved',
  [
    'text/plain',
    'text/html',
    'image/png',
    'electron application/osclipboard;format="Rich Text Format"',
    'electron application/osclipboard;format="CF_HDROP"',
    'electron application/osclipboard;format="FileNameW"',
    'electron application/osclipboard;format="Shell IDList Array"',
    'electron application/osclipboard;format="Preferred DropEffect"'
  ].every((t) => !shouldSkipClipboardFormat(t))
)

console.log(`${total - failed}/${total} passed`)
process.exit(failed ? 1 : 0)
