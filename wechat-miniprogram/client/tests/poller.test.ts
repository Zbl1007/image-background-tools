import { Poller, type Timer } from '../miniprogram/core/poller'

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
