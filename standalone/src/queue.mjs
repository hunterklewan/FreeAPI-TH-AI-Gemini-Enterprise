/**
 * Per-key FIFO async serializer to prevent overlapping requests on the same session.
 */
export class SessionQueue {
  constructor() {
    /** @type {Map<string, Promise<void>>} */
    this._tails = new Map()
  }

  /**
   * Run `fn` exclusively for `key`.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} fn
   * @param {AbortSignal} [signal]
   * @returns {Promise<T>}
   */
  run(key, fn, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const prev = this._tails.get(key) || Promise.resolve()
    let release
    const next = new Promise((resolve) => {
      release = resolve
    })
    const chained = prev.then(() => next)
    this._tails.set(key, chained)

    const execution = prev.then(async () => {
      try {
        signal?.throwIfAborted()
        return await fn()
      } finally {
        release()
        if (this._tails.get(key) === chained) {
          this._tails.delete(key)
        }
      }
    })
    if (!signal) return execution
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      execution.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
    })
  }
}
