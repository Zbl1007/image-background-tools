import { Poller, retryTransient, type Timer } from '../miniprogram/core/poller'

const timer: Timer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('pauses pending timers, resumes immediately and stops at a final value', async () => {
  const fetch = vi.fn<() => Promise<string>>().mockResolvedValueOnce('running').mockResolvedValueOnce('done')
  const onUpdate = vi.fn()
  const onError = vi.fn()
  const poller = new Poller(fetch, (value) => value === 'done', { timer })

  poller.start(onUpdate, onError)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(0)
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith('running')
  poller.pause()
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).toHaveBeenCalledTimes(1)

  poller.resume()
  expect(fetch).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(0)
  expect(onUpdate.mock.calls).toEqual([['running'], ['done']])
  poller.resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(onError).not.toHaveBeenCalled()
})

test.each([
  { intervalMs: undefined, expected: 1500 },
  { intervalMs: 100, expected: 1500 },
  { intervalMs: 2500, expected: 2500 },
])('schedules at $expected ms with intervalMs=$intervalMs', async ({ intervalMs, expected }) => {
  const fetch = vi.fn(async () => 'running')
  const poller = new Poller(fetch, () => false, { timer, intervalMs })
  poller.start(vi.fn(), vi.fn())

  await vi.advanceTimersByTimeAsync(expected - 1)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  poller.stop()
  await vi.advanceTimersByTimeAsync(expected * 2)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('suppresses an older in-flight result when resuming', async () => {
  let resolveOld!: (value: string) => void
  const old = new Promise<string>((resolve) => { resolveOld = resolve })
  const fetch = vi.fn<() => Promise<string>>().mockReturnValueOnce(old).mockResolvedValue('running')
  const onUpdate = vi.fn()
  const poller = new Poller(fetch, (value) => value === 'done', { timer })

  poller.start(onUpdate, vi.fn())
  poller.pause()
  poller.resume()
  expect(fetch).toHaveBeenCalledTimes(2)
  resolveOld('done')
  await vi.advanceTimersByTimeAsync(0)
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith('running')
  await vi.advanceTimersByTimeAsync(1500)
  expect(fetch).toHaveBeenCalledTimes(3)
  poller.stop()
})

test('stop discards a pending rejection before a new start', async () => {
  let rejectOld!: (reason: unknown) => void
  const old = new Promise<string>((_, reject) => { rejectOld = reject })
  const fetch = vi.fn<() => Promise<string>>().mockReturnValueOnce(old).mockResolvedValueOnce('done')
  const oldError = vi.fn()
  const onUpdate = vi.fn()
  const poller = new Poller(fetch, (value) => value === 'done', { timer })

  poller.start(vi.fn(), oldError)
  poller.stop()
  rejectOld(new Error('late failure'))
  poller.start(onUpdate, vi.fn())
  await vi.advanceTimersByTimeAsync(3000)
  expect(oldError).not.toHaveBeenCalled()
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith('done')
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('reports a fetch failure once and ends that run', async () => {
  const error = new Error('offline')
  const fetch = vi.fn<() => Promise<string>>().mockRejectedValue(error)
  const onUpdate = vi.fn()
  const onError = vi.fn()
  const poller = new Poller(fetch, () => false, { timer })
  poller.start(onUpdate, onError)

  await vi.advanceTimersByTimeAsync(3000)
  expect(onError).toHaveBeenCalledExactlyOnceWith(error)
  expect(onUpdate).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('recovers after two network failures at the normal polling interval', async () => {
  const error = { code: 'NETWORK', status: 0 }
  const fetch = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockResolvedValue('done')
  const onUpdate = vi.fn()
  const onError = vi.fn()
  const shouldRetry = vi.fn(retryTransient())
  const poller = new Poller(fetch, (value) => value === 'done', { timer, shouldRetry })

  poller.start(onUpdate, onError)
  await vi.advanceTimersByTimeAsync(1499)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1499)
  expect(fetch).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)

  expect(fetch).toHaveBeenCalledTimes(3)
  expect(shouldRetry.mock.calls).toEqual([[error, 1], [error, 2]])
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith('done')
  expect(onError).not.toHaveBeenCalled()
})

test('reports the fourth consecutive transient failure once and stops', async () => {
  const error = { code: 'NETWORK', status: 0 }
  const lastError = { status: 503 }
  const fetch = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockRejectedValue(lastError)
  const onUpdate = vi.fn()
  const onError = vi.fn()
  const poller = new Poller(fetch, () => false, { timer, shouldRetry: retryTransient() })

  poller.start(onUpdate, onError)
  await vi.advanceTimersByTimeAsync(4499)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(onError).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)

  expect(fetch).toHaveBeenCalledTimes(4)
  expect(onError).toHaveBeenCalledExactlyOnceWith(lastError)
  expect(onUpdate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(onError).toHaveBeenCalledTimes(1)
})

test('immediately reports a quota error without retrying', async () => {
  const error = { code: 'QUOTA_EXCEEDED', status: 429 }
  const fetch = vi.fn<() => Promise<string>>().mockRejectedValue(error)
  const onError = vi.fn()
  const poller = new Poller(fetch, () => false, { timer, shouldRetry: retryTransient() })

  poller.start(vi.fn(), onError)
  await vi.advanceTimersByTimeAsync(0)
  expect(onError).toHaveBeenCalledExactlyOnceWith(error)
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledTimes(1)
})

test('a successful fetch resets the consecutive failure count', async () => {
  const rateLimit = { code: 'RATE_LIMITED', status: 429 }
  const serverError = Object.assign(new Error('server error'), { status: 500 })
  const fetch = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(rateLimit)
    .mockResolvedValueOnce('running')
    .mockRejectedValueOnce(serverError)
    .mockResolvedValue('done')
  const onUpdate = vi.fn()
  const onError = vi.fn()
  const shouldRetry = vi.fn(retryTransient(1))
  const poller = new Poller(fetch, (value) => value === 'done', { timer, shouldRetry })

  poller.start(onUpdate, onError)
  await vi.advanceTimersByTimeAsync(4500)

  expect(shouldRetry.mock.calls).toEqual([[rateLimit, 1], [serverError, 1]])
  expect(onUpdate.mock.calls).toEqual([['running'], ['done']])
  expect(onError).not.toHaveBeenCalled()
})

test('pausing a pending retry preserves its failure count on resume', async () => {
  const error = { code: 'NETWORK', status: 0 }
  const fetch = vi.fn<() => Promise<string>>().mockRejectedValue(error)
  const onError = vi.fn()
  const poller = new Poller(fetch, () => false, { timer, shouldRetry: retryTransient(1) })

  poller.start(vi.fn(), onError)
  await vi.advanceTimersByTimeAsync(0)
  poller.pause()
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(onError).not.toHaveBeenCalled()

  poller.resume()
  expect(fetch).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(3000)
  expect(onError).toHaveBeenCalledExactlyOnceWith(error)
  expect(fetch).toHaveBeenCalledTimes(2)
})
