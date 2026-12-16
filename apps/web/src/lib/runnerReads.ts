// Limit discovery reads independently. Interactive commands and writes never queue here.
type Queue = { active: number; waiting: Set<() => void>; failures: number; retryAt: number }
const queues = new Map<string, Queue>()

export function runnerReady(scope: string) {
  const queue = queues.get(scope)
  if (!queue) return
  queue.failures = queue.retryAt = 0
  if (!queue.active) queues.delete(scope)
}

function waitForSlot(queue: Queue, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      queue.waiting.delete(next)
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(signal?.reason)
    }
    function next() {
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new DOMException('执行机请求排队超时，请稍后重试', 'TimeoutError'))
    }, 30_000)
    queue.waiting.add(next)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

// Bound even transports that cannot cancel a handshake. Queue time is separate.
async function attempt<T>(
  signal: AbortSignal | null | undefined,
  read: (signal: AbortSignal) => Promise<T>,
  target: string,
) {
  const controller = new AbortController()
  const deadline = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  deadline.throwIfAborted()
  const timer = setTimeout(
    () => controller.abort(new DOMException(`${target}读取超时，请稍后重试`, 'TimeoutError')),
    12_000,
  )
  try {
    return await new Promise<T>((resolve, reject) => {
      const abort = () => reject(deadline.reason)
      deadline.addEventListener('abort', abort, { once: true })
      read(deadline)
        .then(resolve, reject)
        .finally(() => deadline.removeEventListener('abort', abort))
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function discoveryRead<T>(
  signal: AbortSignal | null | undefined,
  read: (signal: AbortSignal) => Promise<T>,
  target = '执行机',
) {
  try {
    return await attempt(signal, read, target)
  } catch (error) {
    signal?.throwIfAborted()
    if ((error as Error)?.name !== 'TimeoutError' && !(error instanceof TypeError)) throw error
    return attempt(signal, read, target)
  }
}

export async function runnerRead<T>(
  scope: string,
  signal: AbortSignal | null | undefined,
  read: (signal: AbortSignal) => Promise<T>,
) {
  signal?.throwIfAborted()
  const queue: Queue = queues.get(scope) ?? { active: 0, waiting: new Set(), failures: 0, retryAt: 0 }
  queues.set(scope, queue)
  if (queue.active >= 2) await waitForSlot(queue, signal)
  else queue.active++
  try {
    signal?.throwIfAborted()
    if (queue.retryAt > Date.now()) throw new DOMException('执行机暂时无响应，请稍后重试', 'TimeoutError')
    try {
      const result = await discoveryRead(signal, read)
      queue.failures = queue.retryAt = 0
      return result
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (
        !signal?.aborted &&
        ((error as Error)?.name === 'TimeoutError' || status === 503 || status === 504 || error instanceof TypeError)
      ) {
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
