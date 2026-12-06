/**
 * A bounded cache that evicts the least recently used entry when it is full.
 * With `ttl`, an entry also disappears that many milliseconds after it was set.
 */
export class Cache {
  #entries = new Map()
  #capacity
  #ttl
  #now

  constructor({ capacity = 100, ttl = Infinity, now = Date.now } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new RangeError('capacity must be a positive integer')
    this.#capacity = capacity
    this.#ttl = ttl
    this.#now = now
  }

  #prune() {
    const time = this.#now()
    for (const [key, entry] of this.#entries) if (time >= entry.expiresAt) this.#entries.delete(key)
  }

  get size() {
    this.#prune()
    return this.#entries.size
  }

  has(key) {
    this.#prune()
    return this.#entries.has(key)
  }

  /** Returns the value and marks the entry as most recently used. */
  get(key) {
    this.#prune()
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return entry.value
  }

  set(key, value) {
    this.#prune()
    this.#entries.delete(key)
    this.#entries.set(key, { value, expiresAt: this.#now() + this.#ttl })
    if (this.#entries.size > this.#capacity) this.#entries.delete(this.#entries.keys().next().value)
    return this
  }
}
