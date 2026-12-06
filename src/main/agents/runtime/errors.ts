export class InterruptedRun extends Error {
  constructor() {
    super('Stopped by the user.')
  }
}
