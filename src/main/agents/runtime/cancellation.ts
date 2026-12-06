import { InterruptedRun } from './errors'

export async function untilAborted<T>(
  work: () => T | PromiseLike<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new InterruptedRun()
  let interrupt!: () => void
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt = () => reject(new InterruptedRun())
  })
  signal.addEventListener('abort', interrupt, { once: true })
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        if (signal.aborted) throw new InterruptedRun()
        return work()
      }),
      interrupted,
    ])
  } finally {
    signal.removeEventListener('abort', interrupt)
  }
}
