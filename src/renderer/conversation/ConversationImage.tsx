import { ImageIcon } from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ContextType,
  type ReactNode,
} from 'react'
import { LINK_URL_LIMIT } from '../../shared/attachments'
import { errorMessage } from '../../shared/contracts/errors'
import type { ImagePreview, ImagePreviewScope, ImageReference } from '../../shared/image-preview'

export interface ImageSelection {
  label: string
  request: Promise<ImagePreview>
  navigation?: {
    index: number
    count: number
    previous?: () => void
    next?: () => void
  }
}

export const ConversationImages = createContext<{
  scope: ImagePreviewScope
  open(selection: ImageSelection): void
} | null>(null)

const imageExtension = /\.(?:png|jpe?g|webp)$/i

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function localImageReference(href: string): ImageReference | null {
  if (!href || href.length > LINK_URL_LIMIT || /[\u0000-\u001f]/.test(href)) return null
  if (/^file:/i.test(href)) {
    const url = URL.parse(href)
    return url && !url.hostname && imageExtension.test(url.pathname)
      ? { kind: 'file', path: url.href }
      : null
  }
  const path = decodePath(href)
  if (
    /^(?:[\\/]{2}|#)/.test(path) ||
    (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path))
  )
    return null
  return imageExtension.test(path) ? { kind: 'file', path } : null
}

const previewActions = new WeakMap<HTMLButtonElement, () => void>()

function ImageTile({
  name,
  label,
  reference,
  scope,
  open,
}: ImageSelectionContext & { name: string; label: string; reference: ImageReference }) {
  const button = useRef<HTMLButtonElement>(null)
  const opening = useRef(false)
  const [busy, setBusy] = useState(false)
  const [clickToOpen, setClickToOpen] = useState(false)
  const [thumbnail, setThumbnail] = useState<string>()
  const [error, setError] = useState<string>()
  const { path } = reference

  useEffect(() => {
    if (!button.current) return
    let current = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!current || !entry?.isIntersecting) return
      observer.disconnect()
      if (opening.current) return
      void window.cohort.readImagePreview(scope, { kind: 'file', path }, false).then(
        (preview) => {
          if (!current) return
          if (preview) setThumbnail((image) => image ?? preview.thumbnail)
          else setClickToOpen(true)
        },
        (failure: unknown) => {
          if (current && !opening.current) setError(errorMessage(failure))
        },
      )
    })
    observer.observe(button.current)
    return () => {
      current = false
      observer.disconnect()
    }
  }, [path, scope])

  const select = (): void => {
    const current = button.current
    if (!current || opening.current) return
    opening.current = true
    setBusy(true)
    setError(undefined)
    const request = window.cohort.readImagePreview(scope, reference, true).then((preview) => {
      if (!preview?.original) throw new Error('The original image is unavailable.')
      return preview
    })
    void request.then(
      (preview) => {
        opening.current = false
        setBusy(false)
        setThumbnail(preview.thumbnail)
      },
      (failure: unknown) => {
        opening.current = false
        setBusy(false)
        setError(errorMessage(failure))
      },
    )
    const history = current.closest('.conversation-scroll')
    const tiles = Array.from(
      history?.querySelectorAll<HTMLButtonElement>('.conversation-image > button') ?? [],
    ).filter((tile) => previewActions.has(tile) && !tile.closest('details:not([open])'))
    const index = tiles.indexOf(current)
    const adjacent = (tile?: HTMLButtonElement) => tile && (() => previewActions.get(tile)?.())
    open({
      label,
      request,
      navigation:
        index >= 0 && tiles.length > 1
          ? {
              index,
              count: tiles.length,
              previous: adjacent(tiles[index - 1]),
              next: adjacent(tiles[index + 1]),
            }
          : undefined,
    })
  }
  useLayoutEffect(() => {
    const tile = button.current
    if (!tile) return
    previewActions.set(tile, select)
    return () => {
      previewActions.delete(tile)
    }
  })

  const suffix = Array.from(name).slice(-10).join('')
  return (
    <span className="conversation-image">
      <button
        ref={button}
        type="button"
        aria-label={`Preview ${label}`}
        aria-busy={busy || undefined}
        aria-description={clickToOpen && !thumbnail ? path : undefined}
        title={clickToOpen && !thumbnail ? path : label}
        onClick={(event) => {
          if (event.isTrusted) select()
        }}
      >
        {thumbnail ? (
          <>
            <img src={thumbnail} alt="" />
            <span className="conversation-image-caption" title={name} dir="ltr">
              <span>{name.slice(0, -suffix.length)}</span>
              {suffix}
            </span>
          </>
        ) : (
          <span className="conversation-image-placeholder">
            <ImageIcon size={20} aria-hidden="true" />
            {clickToOpen ? 'Open local image' : 'Preview image'}
            {clickToOpen && (
              <small className="conversation-image-path" dir="ltr">
                {path}
              </small>
            )}
          </span>
        )}
      </button>
      {error && (
        <span className="error" role="status">
          {error}
        </span>
      )}
    </span>
  )
}

type ImageSelectionContext = NonNullable<ContextType<typeof ConversationImages>>

export function ConversationImage({
  reference,
  label,
  fallback,
}: {
  reference: ImageReference
  label?: string
  fallback: ReactNode
}) {
  const context = useContext(ConversationImages)
  if (!context) return fallback
  const path = /^file:/i.test(reference.path)
    ? decodePath(new URL(reference.path).pathname)
    : reference.path
  const name = path.split(/[\\/]/).at(-1) || 'Image'
  return (
    <ImageTile
      key={`${context.scope.discussionId}\0${context.scope.sourceId}\0${JSON.stringify(reference)}`}
      name={name}
      label={label || name}
      reference={reference}
      {...context}
    />
  )
}
