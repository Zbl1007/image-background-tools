import { CutoutStore } from '../miniprogram/pages/cutout/store'
import type * as CutoutApi from '../miniprogram/services/cutout-api'

// Keep the injected store tests independent of the API module's WeChat environment.
vi.mock('../miniprogram/services/cutout-api', () => ({}))

const photo = { path: 'work.jpg', width: 480, height: 852 }
const nextPhoto = { path: 'next.jpg', width: 852, height: 480 }
const expiredMessage = '结果已过期，请重新处理。'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const api = {
    submitCutout: vi.fn<typeof CutoutApi.submitCutout>().mockResolvedValue({ jobId: 'j1', position: 1 }),
    getCutout: vi.fn<typeof CutoutApi.getCutout>().mockResolvedValue({ status: 'running' }),
    downloadMask: vi.fn<typeof CutoutApi.downloadMask>().mockResolvedValue('mask.png'),
    deleteCutout: vi.fn<typeof CutoutApi.deleteCutout>().mockResolvedValue(undefined),
  }
  const releaseFile = vi.fn<(path: string) => void>()
  const store = new CutoutStore(api, releaseFile)
  void store.setPhoto(photo)
  return { api, releaseFile, store }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('cutout store ignores second submit while active', async () => {
  const { api, store } = setup()

  await Promise.all([store.submit(), store.submit()])
  await vi.advanceTimersByTimeAsync(0)
  await store.submit()

  expect(api.submitCutout).toHaveBeenCalledExactlyOnceWith(photo.path)
  expect(store.state.job).toMatchObject({ id: 'j1', status: 'running' })
})

test('done job downloads mask then deletes server copy', async () => {
  const { api, store } = setup()
  const download = deferred<string>()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockReturnValue(download.promise)

  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  expect(api.downloadMask).toHaveBeenCalledExactlyOnceWith('j1')
  expect(api.deleteCutout).not.toHaveBeenCalled()
  expect(store.state.maskPath).toBeNull()

  download.resolve('mask.png')
  await vi.advanceTimersByTimeAsync(3000)
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state.maskPath).toBe('mask.png')
  expect(store.state.job).toBeNull()
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  store.setColor('#438edb')
  store.setFeather(2)
  store.setView('transparent')
  expect(store.exportSource()).toEqual({
    photoPath: photo.path, width: photo.width, height: photo.height,
    maskPath: 'mask.png', color: '#438EDB', feather: 2,
  })
  expect(api.submitCutout).toHaveBeenCalledTimes(1)
})

test('expired job shows message', async () => {
  const { api, store } = setup()
  api.getCutout.mockResolvedValue({ status: 'expired' })

  await store.submit()
  await vi.advanceTimersByTimeAsync(3000)

  expect(store.state.error).toBe(expiredMessage)
  expect(store.state.job).toBeNull()
  expect(api.downloadMask).not.toHaveBeenCalled()
  expect(api.getCutout).toHaveBeenCalledTimes(1)
})

test('shows the expiry message if the result expires before download', async () => {
  const { api, store } = setup()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockRejectedValue({ code: 'JOB_EXPIRED' })

  await store.submit()
  await vi.advanceTimersByTimeAsync(0)

  expect(store.state).toMatchObject({ job: null, maskPath: null, error: expiredMessage })
  expect(api.deleteCutout).not.toHaveBeenCalled()
})

test('setPhoto clears previous mask and cancels running job', async () => {
  const { api, releaseFile, store } = setup()
  api.getCutout.mockResolvedValueOnce({ status: 'done' })
  api.submitCutout.mockResolvedValueOnce({ jobId: 'completed', position: 1 })
  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.maskPath).toBe('mask.png')

  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.job).toMatchObject({ id: 'j1', status: 'running' })
  await store.setPhoto(nextPhoto)
  await vi.advanceTimersByTimeAsync(3000)

  expect(api.deleteCutout.mock.calls).toEqual([['completed'], ['j1']])
  expect(store.state).toMatchObject({ photo: nextPhoto, maskPath: null, job: null })
  expect(releaseFile).toHaveBeenCalledWith(photo.path)
  expect(releaseFile).toHaveBeenCalledWith('mask.png')
  expect(api.getCutout).toHaveBeenCalledTimes(2)
})

test('pauses polling while hidden and fetches immediately on return', async () => {
  const { api, store } = setup()
  api.getCutout.mockResolvedValueOnce({ status: 'queued', position: 2 })
  const upload = deferred<{ jobId: string; position: number }>()
  api.submitCutout.mockReturnValue(upload.promise)

  const submit = store.submit()
  store.pause()
  upload.resolve({ jobId: 'j1', position: 2 })
  await submit
  expect(api.getCutout).not.toHaveBeenCalled()
  expect(api.deleteCutout).not.toHaveBeenCalled()

  store.resume()
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(0)
  store.pause()
  await vi.advanceTimersByTimeAsync(3000)
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  expect(store.state.job).toEqual({ id: 'j1', status: 'queued', position: 2 })

  store.resume()
  expect(api.getCutout).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.job?.status).toBe('running')
})

test('keeps polling at the normal interval after a transient error', async () => {
  const { api, store } = setup()
  api.getCutout.mockRejectedValueOnce({ code: 'NETWORK', status: 0 })

  await store.submit()
  await vi.advanceTimersByTimeAsync(1499)
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  expect(store.state.error).toBeNull()

  await vi.advanceTimersByTimeAsync(1)
  expect(api.getCutout).toHaveBeenCalledTimes(2)
  expect(store.state.job?.status).toBe('running')
})

test('cancels the known task when repeated errors end polling', async () => {
  const { api, store } = setup()
  const networkError = { code: 'NETWORK', status: 0, message: '网络连接失败，请检查网络后重试。' }
  api.getCutout.mockRejectedValue(networkError)

  await store.submit()
  await vi.advanceTimersByTimeAsync(4499)
  expect(api.deleteCutout).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(3001)
  expect(api.getCutout).toHaveBeenCalledTimes(4)
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state).toMatchObject({ job: null, error: networkError.message })
})

test('deletes a task ID received after its submission was cancelled', async () => {
  const { api, store } = setup()
  const upload = deferred<{ jobId: string; position: number }>()
  api.submitCutout.mockReturnValueOnce(upload.promise)

  const oldSubmit = store.submit()
  await store.cancel()
  await store.setPhoto(nextPhoto)
  await store.submit()
  upload.resolve({ jobId: 'cancelled', position: 1 })
  await oldSubmit

  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('cancelled')
  expect(api.getCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state).toMatchObject({ photo: nextPhoto, job: { id: 'j1' }, error: null })
})

test('a mask downloaded after changing the photo is released and never published', async () => {
  const { api, releaseFile, store } = setup()
  const download = deferred<string>()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockReturnValue(download.promise)

  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  await store.setPhoto(nextPhoto)
  download.resolve('late.png')
  await vi.advanceTimersByTimeAsync(0)

  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(releaseFile).toHaveBeenCalledWith('late.png')
  expect(store.state).toMatchObject({ photo: nextPhoto, maskPath: null, job: null, error: null })
})
