const sources = new WeakMap<HTMLElement, string>()
const timers = new WeakMap<HTMLButtonElement, number>()
const attachedDocuments = new WeakSet<Document>()
let lastAnnouncement = ''

const COPY_FEEDBACK_MS = 2_000

async function writeClipboard(text: string, view: Window): Promise<void> {
  const cohort = (view as Window & { cohort?: { copy?(value: string): Promise<void> } }).cohort
  if (cohort?.copy) {
    await cohort.copy(text)
    return
  }
  if (!view.navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable.')
  await view.navigator.clipboard.writeText(text)
}

export function registerCodeCopySource(element: HTMLElement, text: string): void {
  sources.set(element, text)
}

export function unregisterCodeCopySource(element: HTMLElement): void {
  sources.delete(element)
}

export function reportCopyStatus(button: HTMLButtonElement, ok: boolean, view: Window): void {
  const status = button.parentElement?.querySelector<HTMLElement>('[role="status"]') ?? null
  const existing = timers.get(button)
  if (existing !== undefined) view.clearTimeout(existing)
  button.removeAttribute('data-copied')
  button.removeAttribute('data-failed')
  let message = ok ? 'Copied' : 'Copy failed'
  if (message === lastAnnouncement) message += '\u00A0'
  lastAnnouncement = message
  if (status) status.textContent = ''
  void button.offsetWidth
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '')
  const announce = () => {
    if (status) status.textContent = message
  }
  if (typeof view.requestAnimationFrame === 'function') view.requestAnimationFrame(announce)
  else announce()
  timers.set(
    button,
    view.setTimeout(() => {
      button.removeAttribute('data-copied')
      button.removeAttribute('data-failed')
      if (status) status.textContent = ''
      timers.delete(button)
    }, COPY_FEEDBACK_MS),
  )
}

export async function copyCodeTarget(
  button: HTMLButtonElement,
  target: HTMLElement,
): Promise<void> {
  const view = button.ownerDocument.defaultView
  if (!view) return
  const text = sources.get(target) ?? target.textContent ?? ''
  if (!text) return
  try {
    await writeClipboard(text, view)
    reportCopyStatus(button, true, view)
  } catch {
    reportCopyStatus(button, false, view)
  }
}

export function ensureCodeCopyHandler(doc: Document): void {
  if (attachedDocuments.has(doc)) return
  const view = doc.defaultView
  if (!view) return
  attachedDocuments.add(doc)
  if ('CommandEvent' in view) {
    doc.addEventListener(
      'command',
      (event: Event) => {
        const commandEvent = event as Event & { command?: string; source?: Element | null }
        if (
          commandEvent.command !== '--copy' ||
          !(commandEvent.source instanceof view.HTMLButtonElement) ||
          !(commandEvent.target instanceof view.HTMLElement)
        )
          return
        void copyCodeTarget(commandEvent.source, commandEvent.target)
      },
      true,
    )
    return
  }
  doc.addEventListener('click', (event: Event) => {
    if (event.defaultPrevented || !(event.target instanceof view.Element)) return
    const button = event.target.closest('button[command="--copy"]')
    if (!(button instanceof view.HTMLButtonElement)) return
    const targetId = button.getAttribute('commandfor')
    if (!targetId) return
    const target = doc.getElementById(targetId)
    if (target instanceof view.HTMLElement) void copyCodeTarget(button, target)
  })
}
