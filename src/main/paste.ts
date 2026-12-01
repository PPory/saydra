import { clipboard, ClipboardItem } from 'electron'
import { planClipboardRestore } from './paste-check'
import { platform } from './platform'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Snapshot = Array<Record<string, Blob | Electron.ClipboardBookmark>>

// Serialize all clipboard transactions (copySelection, pasteText + its background
// restore) so a quick follow-up dictation never snapshots our temporary text.
let clipboardChain: Promise<void> = Promise.resolve()
let clipboardLocks = 0

function acquireClipboard(): Promise<() => void> {
  clipboardLocks++
  const prev = clipboardChain
  let release!: () => void
  clipboardChain = new Promise<void>((r) => (release = r))
  return prev.then(() => () => {
    clipboardLocks--
    release()
  })
}

export const isClipboardBusy = (): boolean => clipboardLocks > 0
export const waitForClipboard = (): Promise<void> => clipboardChain

async function fallbackTextSnapshot(): Promise<Snapshot | null> {
  const text = await clipboard.readText().catch(() => '')
  return text ? [{ 'text/plain': new Blob([text], { type: 'text/plain' }) }] : null
}

// Read every format eagerly: getType() is lazy and would return our text once
// the clipboard has been overwritten. Returns null on read failure so restore()
// never wipes what we could not capture; [] means the clipboard was truly empty.
async function snapshot(): Promise<Snapshot | null> {
  try {
    const items = await clipboard.read()
    if (!items.length) return []
    const entries: Snapshot = []
    for (const item of items) {
      const entry: Snapshot[number] = {}
      for (const type of item.types) {
        try {
          entry[type] = await item.getType(type)
        } catch {
          // One unreadable custom/OLE format must not drop the rest of the item.
        }
      }
      if (Object.keys(entry).length) entries.push(entry)
    }
    return entries.length ? entries : await fallbackTextSnapshot()
  } catch {
    return await fallbackTextSnapshot()
  }
}

// The text is on the clipboard for a fraction of a second, and the restored content
// was recorded when the user copied it: both are marked so clipboard history
// (Win+V), cloud sync and clipboard managers don't log every dictation or a duplicate.
const transient = (): Record<string, Blob> =>
  Object.fromEntries(
    platform.transientFormats.map((f) => [`electron application/osclipboard;format="${f}"`, new Blob([new Uint8Array(4)])])
  )

async function writeTransientText(text: string): Promise<void> {
  try {
    await clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), ...transient() })])
  } catch (err) {
    console.warn('transient clipboard write failed', err)
    await clipboard.writeText(text)
  }
}

async function restore(snap: Snapshot | null): Promise<void> {
  const plan = planClipboardRestore(snap)
  if (plan.kind === 'skip') return
  if (plan.kind === 'clear') return clipboard.clear()
  try {
    await clipboard.write(plan.entries.map((e, i) => new ClipboardItem({ ...(i ? {} : transient()), ...(e as Record<string, Blob>) })))
  } catch {
    await clipboard.write(plan.entries.map((e) => new ClipboardItem(e as Record<string, Blob>)))
  }
}

const COPY_WAIT_MS = 400

// The text selected in the app in front, via Ctrl+C and the clipboard (which is
// put back afterwards); null when nothing is selected.
export async function copySelection(appName: string | null): Promise<string | null> {
  if (appName && platform.copyInterrupts(appName)) return null
  const release = await acquireClipboard()
  try {
    const backup = await snapshot()
    clipboard.clear()
    platform.pressCopy()
    let text = ''
    for (let waited = 0; waited < COPY_WAIT_MS && !text; waited += 25) {
      await sleep(25)
      text = await clipboard.readText()
    }
    await restore(backup).catch((err) => console.warn('clipboard restore failed', err))
    if (!text.trim()) return null
    // A single line ending in a line break is an editor copying the caret's line, not a selection.
    if (appName && platform.copiesLine(appName) && /^[^\n]*\r?\n$/.test(text)) return null
    return text
  } finally {
    release()
  }
}

export interface PasteOptions {
  landed?: () => Promise<boolean | null>
  pressed?: () => void
  onSettled?: (ok: boolean | null) => void
}

// Paste via clipboard + Ctrl+V, resolving as soon as the keystroke is sent so the
// floating bar finishes immediately. Waiting for the target app, checking whether
// the paste landed, and putting the user's clipboard back finish in the background
// while holding the clipboard lock.
export async function pasteText(text: string, opts: PasteOptions = {}): Promise<void> {
  const release = await acquireClipboard()
  let backup: Snapshot | null
  try {
    backup = await snapshot()
    await writeTransientText(text)
    await sleep(30)
    platform.pressPaste()
    opts.pressed?.()
  } catch (err) {
    release()
    throw err
  }
  void (async () => {
    let ok: boolean | null = null
    try {
      // Give the target app time to read the clipboard before restoring it.
      await sleep(300)
      ok = opts.landed ? await opts.landed().catch(() => null) : null
      if ((await clipboard.readText().catch(() => null)) === text) {
        await restore(backup).catch((err) => console.warn('clipboard restore failed', err))
      }
    } finally {
      release()
    }
    opts.onSettled?.(ok)
  })()
}
