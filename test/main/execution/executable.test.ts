import { describe, expect, it, vi } from 'vitest'
import { Executable, type ExecutionHooks } from '../../../src/main/execution/executable'

interface Context {
  signal: AbortSignal
}

class Operation extends Executable<number, number, Context> {
  constructor(
    readonly work: (input: number, context: Context) => Promise<number> = vi.fn(
      async (input: number) => input * 2,
    ),
    hooks: ExecutionHooks<number, number, Context> = {},
  ) {
    super(hooks)
  }

  protected executeCore(input: number, context: Context): Promise<number> {
    return this.work(input, context)
  }
}

describe('Executable lifecycle', () => {
  it('awaits asynchronous hooks in order and preserves the typed result and context', async () => {
    const order: string[] = []
    const context = { signal: new AbortController().signal }
    const operation = new Operation(
      vi.fn(async (input) => {
        order.push('execute')
        return input * 2
      }),
      {
        preExecute: async (input, received) => {
          expect(input).toBe(3)
          expect(received).toBe(context)
          await Promise.resolve()
          order.push('pre')
        },
        postExecute: async (input, output, received) => {
          expect(input).toBe(3)
          expect(output).toBe(6)
          expect(received).toBe(context)
          await Promise.resolve()
          order.push('post')
        },
      },
    )
    expect(await operation.execute(3, context)).toBe(6)
    expect(order).toEqual(['pre', 'execute', 'post'])
  })

  it('does not run the operation after a pre hook fails or turn failure into success', async () => {
    const failure = new Error('pre failed')
    const postExecute = vi.fn(async () => {})
    const operation = new Operation(undefined, {
      preExecute: async () => {
        throw failure
      },
      postExecute,
    })
    await expect(operation.execute(1, { signal: new AbortController().signal })).rejects.toBe(
      failure,
    )
    expect(operation.work).not.toHaveBeenCalled()
    expect(postExecute).not.toHaveBeenCalled()
  })

  it('reports a post hook failure without repeating the operation', async () => {
    const failure = new Error('post failed')
    const operation = new Operation(undefined, {
      postExecute: async () => {
        throw failure
      },
    })
    await expect(operation.execute(1, { signal: new AbortController().signal })).rejects.toBe(
      failure,
    )
    expect(operation.work).toHaveBeenCalledOnce()
  })

  it('leaves error recovery and cancellation semantics to the executable implementation', async () => {
    const postExecute = vi.fn(async () => {})
    class RecoveringOperation extends Operation {
      protected async handleError(error: unknown): Promise<number> {
        if (error instanceof Error && error.message === 'recoverable') return -1
        throw error
      }
    }
    const recovered = new RecoveringOperation(
      vi.fn(async () => {
        throw new Error('recoverable')
      }),
      { postExecute },
    )
    expect(await recovered.execute(1, { signal: new AbortController().signal })).toBe(-1)
    expect(postExecute).toHaveBeenCalledWith(1, -1, expect.anything())

    const interrupted = new Error('interrupted')
    const controller = new AbortController()
    controller.abort()
    const cancelled = new Operation(
      vi.fn(async () => {
        throw interrupted
      }),
      { postExecute },
    )
    await expect(cancelled.execute(1, { signal: controller.signal })).rejects.toBe(interrupted)
    expect(postExecute).toHaveBeenCalledOnce()
  })
})
