import { clipboard, ClipboardItem } from 'electron'
import { planClipboardRestore, shouldSkipClipboardFormat } from './paste-check'
import { platform } from './platform'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Snapshot = Array<Record<string, Blob | Electron.ClipboardBookmark>>

const LIVE_SNAPSHOT_TIMEOUT_MS = 250
const PRE_SNAPSHOT_TIMEOUT_MS = 900
const PRE_SNAPSHOT_REUSE_WAIT_MS = 120
const FALLBACK_TEXT_TIMEOUT_MS = 80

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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    void promise.then(
      (v) => (clearTimeout(timer), resolve(v)),
      () => (clearTimeout(timer), resolve(null))
    )
  })
}

async function fallbackTextSnapshot(): Promise<Snapshot | null> {
  const text = await withTimeout(clipboard.readText().catch(() => ''), FALLBACK_TEXT_TIMEOUT_MS)
  return text ? [{ 'text/plain': new Blob([text], { type: 'text/plain' }) }] : null
}

function formatPriority(type: string): number {
  if (type === 'text/plain') return 0
  if (type === 'text/html' || type === 'image/png') return 1
  if (/format="(CF_HDROP|FileNameW|Shell IDList Array|Preferred DropEffect)"/i.test(type)) return 1
  return 2
}

// Read safe formats eagerly and concurrently under a time cap: getType() is lazy
// and would return our text once overwritten, while slow OLE/Office delayed renders
// must never freeze Ctrl+V for seconds. Returns null on failure so restore() never
// wipes what we could not capture; [] means the clipboard was truly empty.
async function snapshot(timeoutMs = LIVE_SNAPSHOT_TIMEOUT_MS): Promise<Snapshot | null> {
  const deadline = performance.now() + timeoutMs
  try {
    const items = await withTimeout(clipboard.read(), timeoutMs)
    if (items === null) return await fallbackTextSnapshot()
    if (!items.length) return []
    const entries: Snapshot = []
    for (const item of items) {
      const types = item.types.filter((t) => !shouldSkipClipboardFormat(t)).sort((a, b) => formatPriority(a) - formatPriority(b))
      const entry: Snapshot[number] = {}
      const reads = types.map((type) =>
        item
          .getType(type)
          .then((blob) => {
            entry[type] = blob
          })
          .catch(() => {
            // One unreadable custom/OLE format must not drop the rest of the item.
          })
      )
      const left = Math.max(20, deadline - performance.now())
      await withTimeout(Promise.all(reads), left)
      const captured = { ...entry }
      if (Object.keys(captured).length) entries.push(captured)
    }
    return entries.length ? entries : await fallbackTextSnapshot()
  } catch {
    return await fallbackTextSnapshot()
  }
}

export interface PreparedPaste {
  seq: number
  promise: Promise<{ seq: number; snap: Snapshot | null } | null>
}

// Pre-snapshot the clipboard in parallel with refine so heavy payloads (4K images,
// Office ranges) finish before Ctrl+V. Reused only if the OS clipboard sequence
// number is still identical when pasteText() acquires the clipboard lock.
export function preparePaste(): PreparedPaste | null {
  if (isClipboardBusy()) return null
  const seq = platform.clipboardSeq()
  if (seq === null) return null
  const promise = snapshot(PRE_SNAPSHOT_TIMEOUT_MS)
    .then((snap) => {
      if (isClipboardBusy() || platform.clipboardSeq() !== seq) return null
      return { seq, snap }
    })
    .catch(() => null)
  return { seq, promise }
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
    const backup = await snapshot(LIVE_SNAPSHOT_TIMEOUT_MS)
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

export interface PasteOptions<T = unknown> {
  // Captured right before Ctrl+V (in parallel with clipboard prep); dropped if slow
  // so paste is never held up or raced against Ctrl+V.
  before?: () => Promise<T | null>
  landed?: (before: T | null) => Promise<boolean | null>
  pressed?: () => void
  onSettled?: (ok: boolean | null) => void
  prepared?: PreparedPaste | null
}

const BEFORE_PASTE_WAIT_MS = 80

// Paste via clipboard + Ctrl+V, resolving as soon as the keystroke is sent so the
// floating bar finishes immediately. Waiting for the target app, checking whether
// the paste landed, and putting the user's clipboard back finish in the background
// while holding the clipboard lock.
export async function pasteText<T = unknown>(text: string, opts: PasteOptions<T> = {}): Promise<void> {
  const release = await acquireClipboard()
  let backup: Snapshot | null | undefined
  let before: T | null = null
  try {
    const beforePromise = opts.before ? opts.before().catch(() => null) : null
    if (opts.prepared && platform.clipboardSeq() === opts.prepared.seq) {
      const pre = await withTimeout(opts.prepared.promise, PRE_SNAPSHOT_REUSE_WAIT_MS)
      if (pre && platform.clipboardSeq() === pre.seq) backup = pre.snap
    }
    if (backup === undefined) backup = await snapshot(LIVE_SNAPSHOT_TIMEOUT_MS)
    await writeTransientText(text)
    await sleep(30)
    // Wait briefly so `before` always reflects the box BEFORE Ctrl+V (never after).
    if (beforePromise) before = await withTimeout(beforePromise, BEFORE_PASTE_WAIT_MS)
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
      ok = opts.landed ? await opts.landed(before).catch(() => null) : null
      if ((await clipboard.readText().catch(() => null)) === text) {
        await restore(backup ?? null).catch((err) => console.warn('clipboard restore failed', err))
      }
    } finally {
      release()
    }
    opts.onSettled?.(ok)
  })()
}
