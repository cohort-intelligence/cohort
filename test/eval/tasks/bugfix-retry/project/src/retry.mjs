function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export async function retry(operation, { attempts = 3, delayMs = 0, sleep = defaultSleep } = {}) {
  for (let attempt = 0; attempt <= attempts; attempt++) {
    try {
      return operation(attempt)
    } catch {
      await sleep(delayMs)
    }
  }
  throw new Error('retry failed')
}
