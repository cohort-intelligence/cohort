import { useLayoutEffect, useRef, type RefObject } from 'react'

export function useNativeDialog(initialFocus?: RefObject<HTMLElement | null>) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    initialFocus?.current?.focus()
    return () => {
      if (element.open) element.close()
    }
  }, [initialFocus])
  return dialog
}
