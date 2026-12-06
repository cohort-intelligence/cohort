export interface ExecutionHooks<Input, Output, Context> {
  preExecute?(input: Input, context: Context): Promise<void>
  postExecute?(input: Input, output: Output, context: Context): Promise<void>
}

export abstract class Executable<Input, Output, Context> {
  constructor(private readonly hooks: ExecutionHooks<Input, Output, Context> = {}) {}

  async execute(input: Input, context: Context): Promise<Output> {
    let output: Output
    try {
      await this.preExecute(input, context)
      output = await this.executeCore(input, context)
    } catch (error) {
      output = await this.handleError(error, input, context)
    }
    try {
      await this.postExecute(input, output, context)
    } catch (error) {
      output = await this.handleError(error, input, context)
    }
    return output
  }

  protected async preExecute(input: Input, context: Context): Promise<void> {
    await this.hooks.preExecute?.(input, context)
  }

  protected abstract executeCore(input: Input, context: Context): Promise<Output>

  protected async postExecute(input: Input, output: Output, context: Context): Promise<void> {
    await this.hooks.postExecute?.(input, output, context)
  }

  protected async handleError(error: unknown, _input: Input, _context: Context): Promise<Output> {
    throw error
  }
}
