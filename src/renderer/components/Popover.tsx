import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { focusRestoredPopoverControl } from './popover-return'
import './popover.css'

interface PopoverProps {
  label: string
  trigger: ReactNode
  triggerProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    'data-slash-trigger'?: string
  }
  className?: string
  onOpen?(): void
  onClose?(): void
  children(controls: { close(): void; panel: RefObject<HTMLDivElement | null> }): ReactNode
}

export function Popover({
  label,
  trigger,
  triggerProps,
  className = '',
  onOpen,
  onClose,
  children,
}: PopoverProps) {
  const id = useId()
  const triggerButton = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (open && panel.current) focusRestoredPopoverControl(panel.current)
  }, [open])
  const panelNode = (
    <div
      id={id}
      ref={panel}
      popover="auto"
      role="dialog"
      aria-label={label}
      className={`popover-panel ${className}`}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.newState === 'open') onOpen?.()
        if (event.newState === 'closed') onClose?.()
        setOpen(event.newState === 'open')
        if (event.newState === 'closed' && document.activeElement === document.body)
          triggerButton.current?.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing)
          return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.hidePopover()
      }}
    >
      {open && children({ close: () => panel.current?.hidePopover(), panel })}
    </div>
  )
  return (
    <>
      <button
        {...triggerProps}
        ref={triggerButton}
        type="button"
        popoverTarget={id}
        popoverTargetAction="toggle"
        aria-haspopup="dialog"
        aria-controls={id}
        aria-expanded={open}
      >
        {trigger}
      </button>
      {typeof document !== 'undefined' ? createPortal(panelNode, document.body) : panelNode}
    </>
  )
}
