import { ArrowLeft, ImageIcon, X } from 'lucide-react'
import { useEffect, useState } from 'react'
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
  const [scale, setScale] = useState<Scale>('fit')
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
      {preview?.original ? (
        <>
          <div
            className="image-preview-viewport"
            data-scale={scale}
            tabIndex={0}
            aria-label="Image viewport"
          >
            <img src={preview.original} alt={image.label} />
          </div>
          <div className="image-preview-controls">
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
        </>
      ) : (
        <div className="workbench-empty-note" role={error ? 'alert' : 'status'}>
          {error ?? 'Loading image…'}
        </div>
      )}
    </section>
  )
}
