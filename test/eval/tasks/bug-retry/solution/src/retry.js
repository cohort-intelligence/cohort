function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * Calls `operation(attempt)` until it succeeds, at most `attempts` times in total,
 * and rejects with the last error. `delay(attempt)` is the wait in milliseconds
 * between a failed attempt and the next one.
 */
export async function retry(operation, { attempts = 3, delay = () => 0, sleep = wait } = {}) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await operation(attempt)
    } catch (error) {
      lastError = error
      if (attempt < attempts) await sleep(delay(attempt))
    }
  }
  throw lastError
}
