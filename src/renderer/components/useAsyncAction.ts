import { useRef, useState } from 'react'

interface AsyncActionOptions {
  onStart(): void
  onError(error: unknown): void
  busyChanged?(busy: boolean): void
}

export function useAsyncAction({ onStart, onError, busyChanged }: AsyncActionOptions) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const execute = async (action: () => Promise<void>): Promise<void> => {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    busyChanged?.(true)
    onStart()
    try {
      await action()
    } catch (error) {
      onError(error)
    } finally {
      submitting.current = false
      setBusy(false)
      busyChanged?.(false)
    }
  }
  return { busy, execute }
}
