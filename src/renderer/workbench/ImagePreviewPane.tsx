import { ArrowLeft, ChevronLeft, ChevronRight, ImageIcon, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { errorMessage } from '../../shared/contracts/errors'
import type { ImagePreview } from '../../shared/image-preview'
import type { ImageSelection } from '../conversation/ConversationImage'

export function ImagePreviewHeader({
  label,
  fullscreen,
  close,
}: {
  label: string
  fullscreen: boolean
  close(): void
}) {
  const closeLabel = fullscreen ? 'Back to conversation' : 'Close image preview'
  return (
    <div className="workbench-header">
      {fullscreen && (
        <button className="icon-button" aria-label={closeLabel} title={closeLabel} onClick={close}>
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
      )}
      <ImageIcon size={16} aria-hidden="true" />
      <span className="image-preview-title" title={label}>
        {label}
      </span>
      <div className="workbench-header-actions">
        {!fullscreen && (
          <button
            className="icon-button"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

const scales = [
  { value: 'fit', label: 'Fit' },
  { value: 'width', label: 'Fit width' },
  { value: 'original', label: '100%' },
] as const
type Scale = (typeof scales)[number]['value']

export function ImagePreviewPane({ image }: { image: ImageSelection }) {
  const [preview, setPreview] = useState<ImagePreview>()
  const [error, setError] = useState<string>()
  const [scale, setScale] = useState<Scale | number>('fit')
  const viewport = useRef<HTMLDivElement>(null)
  const navigation = image.navigation
  useEffect(() => {
    const area = viewport.current
    const photo = area?.querySelector('img')
    if (!area || !photo || !preview) return
    const zoom = (event: WheelEvent) => {
      if (!event.deltaY || event.shiftKey) return
      event.preventDefault()
      const before = photo.getBoundingClientRect()
      if (!before.width || !before.height) return
      const x = Math.min(1, Math.max(0, (event.clientX - before.left) / before.width))
      const y = Math.min(1, Math.max(0, (event.clientY - before.top) / before.height))
      const delta = event.deltaY * (event.deltaMode === 0 ? (event.ctrlKey ? 0.01 : 0.002) : 0.06)
      const width = Math.max(
        Math.min(32, preview.width),
        Math.min(preview.width * 16, before.width * Math.exp(-delta)),
      )
      // Measure the new centered image before correcting the scroll position around the pointer.
      flushSync(() => setScale(width / preview.width))
      const after = photo.getBoundingClientRect()
      area.scrollBy(
        after.left + after.width * x - event.clientX,
        after.top + after.height * y - event.clientY,
      )
    }
    area.addEventListener('wheel', zoom, { passive: false })
    return () => area.removeEventListener('wheel', zoom)
  }, [preview])
  useEffect(() => {
    let active = true
    void image.request.then(
      (result) => {
        if (!active) return
        if (result.original) setPreview(result)
        else setError('The original image is unavailable.')
      },
      (failure: unknown) => {
        if (active) setError(errorMessage(failure))
      },
    )
    return () => {
      active = false
    }
  }, [image.request])

  return (
    <section className="workbench-tool-panel image-preview-pane" aria-label="Image preview">
      <div className="image-preview-stage">
        {preview?.original ? (
          <div
            ref={viewport}
            className="image-preview-viewport"
            data-scale={typeof scale === 'number' ? 'custom' : scale}
            onPointerDown={(event) => {
              if (event.button === 0 && event.target !== event.currentTarget)
                event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.scrollBy(-event.movementX, -event.movementY)
            }}
            tabIndex={0}
            aria-label="Image viewport"
          >
            <img
              src={preview.original}
              alt={image.label}
              draggable={false}
              style={{ width: typeof scale === 'number' ? scale * preview.width : undefined }}
            />
          </div>
        ) : (
          <div className="workbench-empty-note" role={error ? 'alert' : 'status'}>
            {error ?? 'Loading image…'}
          </div>
        )}
        {navigation && (
          <>
            <button
              className="image-step previous"
              aria-label="Previous image"
              disabled={!navigation.previous}
              onClick={(event) => {
                if (event.isTrusted) navigation.previous?.()
              }}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              className="image-step next"
              aria-label="Next image"
              disabled={!navigation.next}
              onClick={(event) => {
                if (event.isTrusted) navigation.next?.()
              }}
            >
              <ChevronRight size={18} />
            </button>
          </>
        )}
      </div>
      {preview && (
        <div className="image-preview-controls">
          {navigation && (
            <span>
              {navigation.index + 1} / {navigation.count}
            </span>
          )}
          {typeof scale === 'number' && <span>{Math.round(scale * 100)}%</span>}
          <span className="muted">
            {preview.width} &times; {preview.height} px
          </span>
          <div className="image-preview-scales" role="group" aria-label="Image zoom">
            {scales.map(({ value, label }) => (
              <button key={value} aria-pressed={scale === value} onClick={() => setScale(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
