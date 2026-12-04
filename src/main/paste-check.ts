// Did a paste land? Compare the focused element before and after Ctrl+V. Pure, so it can
// be tested. Only a clear "no" counts as a failure: a card then offers to copy the
// text instead of it being lost. Anything we cannot read (WeChat, custom-drawn
// boxes, focus moving to another app) is "can't tell" and handled as before.
import type { FocusInfo } from './platform/helper'

// How much text before the caret to read for the check (see pasteLanded).
export const PASTE_CHECK_CHARS = 60
// Must match MaxDoc in win-helper.ps1 and maxDoc in mac-helper.swift.
export const MAX_DOC_CHARS = 20_000

// Windows: focus on these is not a place text can go (a desktop icon, a list, a button...).
// DataItem is excluded because spreadsheet cells (Excel, WPS) accept Ctrl+V directly.
// macOS has no such rules yet: there only an unchanged box counts as a miss.
const NOT_TEXT = new Set([
  'Button', 'CheckBox', 'Hyperlink', 'Image', 'List', 'ListItem', 'Menu', 'MenuBar', 'MenuItem',
  'RadioButton', 'ScrollBar', 'Slider', 'Tab', 'TabItem', 'Thumb', 'TitleBar', 'ToolBar', 'Tree', 'TreeItem'
])

// The desktop reports itself as a Pane, like WeChat's input box does, so it is told
// apart by window class: desktop icon view, desktop, taskbars.
const NOT_TEXT_CLASSES = new Set(['SysListView32', 'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'])

export const winNotText = (f: FocusInfo): boolean => (!!f.type && NOT_TEXT.has(f.type)) || (!!f.cls && NOT_TEXT_CLASSES.has(f.cls))

const squash = (s: string) => s.replace(/[\s\u200B-\u200D\uFEFF]+/g, '')

export function pasteLanded(
  before: FocusInfo | null,
  after: FocusInfo | null,
  text: string,
  notText: (f: FocusInfo) => boolean = winNotText
): boolean | null {
  if (!before || !after || before.pid !== after.pid) return null
  if (after.text === undefined) return notText(after) && notText(before) ? false : null
  if (before.text === undefined) return null
  if (after.text !== before.text) return true
  const wanted = squash(text)
  if (!wanted) return null
  // Replacing a selection with identical text leaves the box unchanged.
  if (before.selection && squash(before.selection) === wanted) return true
  // Long documents are read only up to a cap, so a paste past it doesn't change
  // `text`; the text just before the caret then ends with what we pasted.
  const tail = wanted.slice(-20)
  if (tail && squash(after.before ?? '').endsWith(tail)) return true
  // Past the read cap without caret context (e.g. ValuePattern), we cannot tell.
  if (before.text.length >= MAX_DOC_CHARS && after.before === undefined) return null
  // Focus moved to another control inside the same app, or the control's class changed.
  if (before.type !== after.type || before.cls !== after.cls) return null
  // Empty -> empty on a control that can take text: canvas/hidden-textarea editors
  // (cloud docs, Monaco/VS Code, custom inputs) keep their proxy box empty, and
  // hitting Enter right away clears chat boxes. Non-text controls still count as missed.
  if (before.text === '' && after.text === '') return notText(after) && notText(before) ? false : null
  return false
}

// OLE bookkeeping and heavy COM embedding formats:
// - DataObject / Ole Private Data point at a dead data object once replaced, and make OLE
//   readers ignore our transient marks.
// - Embed Source / Embedded Object / Object Descriptor / Link Source* / OwnerLink / ObjectLink
//   trigger slow synchronous COM rendering in Office/Excel/Word (up to 1–2 s stalls), while
//   text/plain, text/html, Rich Text Format, image/png and file-drop formats already carry
//   the user-visible clipboard payload.
const SKIP_CLIPBOARD_FORMAT =
  /format="(DataObject|Ole Private Data|Embed Source|Embedded Object|Object Descriptor|Link Source|Link Source Descriptor|OwnerLink|ObjectLink)"/i

export const shouldSkipClipboardFormat = (type: string): boolean => SKIP_CLIPBOARD_FORMAT.test(type)

export type RestorePlan<T> = { kind: 'skip' } | { kind: 'clear' } | { kind: 'write'; entries: Array<Record<string, T>> }

// Decide how to restore a clipboard snapshot:
// - null: snapshotting failed, so never clear or overwrite blindly
// - []: the clipboard was genuinely empty before us, so clear our temporary text
// - non-empty: strip stale/unsafe OLE formats; if nothing usable remains, skip
export function planClipboardRestore<T>(snap: Array<Record<string, T>> | null): RestorePlan<T> {
  if (snap === null) return { kind: 'skip' }
  if (!snap.length) return { kind: 'clear' }
  const entries = snap
    .map((e) => Object.fromEntries(Object.entries(e).filter(([type]) => !shouldSkipClipboardFormat(type))))
    .filter((e) => Object.keys(e).length)
  return entries.length ? { kind: 'write', entries } : { kind: 'skip' }
}
