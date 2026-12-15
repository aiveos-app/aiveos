// Limit discovery reads independently. Interactive commands and writes never queue here.
type Queue = { active: number; waiting: Set<() => void>; failures: number; retryAt: number }
const queues = new Map<string, Queue>()

export async function runnerRead<T>(
  scope: string,
  signal: AbortSignal | null | undefined,
  read: (signal: AbortSignal) => Promise<T>,
) {
  signal?.throwIfAborted()
  const queue: Queue = queues.get(scope) ?? { active: 0, waiting: new Set(), failures: 0, retryAt: 0 }
  queues.set(scope, queue)
  const timeout = AbortSignal.timeout(12_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  deadline.throwIfAborted()
  if (queue.active >= 2) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        queue.waiting.delete(next)
        reject(deadline.reason)
      }
      function next() {
        deadline.removeEventListener('abort', abort)
        queue.waiting.delete(next)
        resolve()
      }
      queue.waiting.add(next)
      deadline.addEventListener('abort', abort, { once: true })
    })
  } else queue.active++
  try {
    deadline.throwIfAborted()
    if (queue.retryAt > Date.now()) throw new Error('runner_read_backoff')
    try {
      // A transport waiting for its initial handshake can outlive a caller.
      const result = await new Promise<T>((resolve, reject) => {
        const abort = () => reject(deadline.reason)
        deadline.addEventListener('abort', abort, { once: true })
        read(deadline)
          .then(resolve, reject)
          .finally(() => deadline.removeEventListener('abort', abort))
      })
      queue.failures = queue.retryAt = 0
      return result
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (!signal?.aborted && (timeout.aborted || status === 503 || status === 504 || error instanceof TypeError)) {
        if (++queue.failures >= 2)
          queue.retryAt = Date.now() + Math.min(15_000, 1000 * 2 ** Math.min(4, queue.failures - 2))
      }
      throw error
    }
  } finally {
    const next = queue.waiting.values().next().value
    if (next) next()
    else if (--queue.active === 0 && !queue.failures) queues.delete(scope)
  }
}
