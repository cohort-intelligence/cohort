/** A minimal synchronous event bus. */
export class EventBus {
  #listeners = new Map()

  on(type, listener) {
    const listeners = this.#listeners.get(type) ?? []
    listeners.push(listener)
    this.#listeners.set(type, listeners)
    return () => this.off(type, listener)
  }

  /** Registers a listener that is removed after its first call. */
  once(type, listener) {
    const wrapper = (payload) => {
      this.off(type, wrapper)
      listener(payload)
    }
    return this.on(type, wrapper)
  }

  off(type, listener) {
    const listeners = this.#listeners.get(type)
    if (!listeners) return
    const index = listeners.indexOf(listener)
    if (index !== -1) listeners.splice(index, 1)
  }

  /** Calls every listener of `type` in registration order and returns how many were called. */
  emit(type, payload) {
    const listeners = this.#listeners.get(type) ?? []
    let called = 0
    for (let index = 0; index < listeners.length; index++) {
      listeners[index](payload)
      called += 1
    }
    return called
  }
}
