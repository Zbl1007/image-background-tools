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

test('the interactive example is local and never becomes a user upload or export source', async () => {
  const { store, api, releaseFile } = setup()
  await store.setPhoto(null)
  store.setColor('#438EDB')
  await store.submit()
  expect(store.state).toMatchObject({ photo: null, maskPath: null, view: 'compare', color: '#438EDB' })
  expect(api.submitCutout).not.toHaveBeenCalled()
  expect(() => store.exportSource()).toThrow('请先选择照片。')
  await store.setPhoto(nextPhoto)
  expect(store.state).toMatchObject({ photo: nextPhoto, view: 'result', maskInfo: null })
  expect(releaseFile.mock.calls).toEqual([[photo.path]])
})

test('a newly confirmed spec follows a replacement chosen before export and is consumed only once', async () => {
  const { store, api } = setup()
  const spec = { width: 295, height: 413, format: 'jpg', fit: 'cover', minKB: 10, limitKB: 20, color: '#438EDB' } as const
  store.acceptSpec(spec)
  await store.setPhoto(nextPhoto)
  expect(store.consumeSpec()).toEqual(spec)
  await store.setPhoto(photo)
  expect(store.consumeSpec()).toBeNull()
  expect(api.submitCutout).not.toHaveBeenCalled()
})

test('the result inspector follows the downloaded mask and clears when replacing a photo', async () => {
  const { store, api } = setup()
  const mask = { width: 480, height: 852, bytes: 72613, elapsedMs: 16418 }
  const download = deferred<string>()
  api.getCutout.mockResolvedValue({ status: 'done', mask })
  api.downloadMask.mockReturnValue(download.promise)
  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.maskInfo).toBeNull()
  download.resolve('new.png')
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state).toMatchObject({ maskPath: 'new.png', maskInfo: mask })
  store.setView('compare')
  store.setColor('#D94646')
  expect(store.state.view).toBe('compare')
  expect(store.exportSource()).toMatchObject({ color: '#D94646', maskPath: 'new.png' })
  await store.setPhoto(nextPhoto)
  expect(store.state.maskInfo).toBeNull()
})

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

test('keeps the known task after repeated errors and cancels only on explicit request', async () => {
  const { api, store } = setup()
  const networkError = { code: 'NETWORK', status: 0, message: '网络连接失败，请检查网络后重试。' }
  api.getCutout.mockRejectedValue(networkError)

  await store.submit()
  await vi.advanceTimersByTimeAsync(4499)
  expect(api.deleteCutout).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(3001)
  expect(api.getCutout).toHaveBeenCalledTimes(4)
  expect(api.deleteCutout).not.toHaveBeenCalled()
  expect(store.state).toMatchObject({ job: { id: 'j1' }, error: networkError.message })
  await store.submit()
  expect(api.submitCutout).toHaveBeenCalledTimes(1)
  await store.cancel()
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state).toMatchObject({ job: null, error: null })
})

test('status and mask network retries never resubmit the photo or poll a completed job', async () => {
  const { api, store } = setup()
  api.getCutout.mockRejectedValue({ status: 503 })
  await store.submit()
  await vi.advanceTimersByTimeAsync(4500)
  expect(store.state.error).toBeTruthy()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockRejectedValueOnce({ code: 'NETWORK' }).mockRejectedValueOnce({ code: 'RATE_LIMITED' })
  store.retry()
  store.retry()
  await vi.advanceTimersByTimeAsync(2999)
  expect(store.state).toMatchObject({ job: { id: 'j1', status: 'done' }, error: null })
  expect(api.downloadMask).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(store.state).toMatchObject({ maskPath: 'mask.png', job: null, error: null })
  expect(api.getCutout).toHaveBeenCalledTimes(5)
  expect(api.downloadMask.mock.calls).toEqual([['j1'], ['j1'], ['j1']])
  expect(api.submitCutout).toHaveBeenCalledTimes(1)
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
})

test('manual download retry keeps the completed job and respects pause and resume', async () => {
  const { api, store } = setup()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockRejectedValue({ code: 'NETWORK', message: '连接失败' })
  await store.submit()
  await vi.advanceTimersByTimeAsync(1500)
  store.pause()
  await vi.advanceTimersByTimeAsync(9000)
  expect(api.downloadMask).toHaveBeenCalledTimes(2)
  store.resume()
  await vi.advanceTimersByTimeAsync(1500)
  expect(store.state).toMatchObject({ job: { status: 'done', id: 'j1' }, error: '连接失败' })
  expect(api.deleteCutout).not.toHaveBeenCalled()
  api.downloadMask.mockResolvedValue('recovered.png')
  store.pause()
  store.resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(api.downloadMask).toHaveBeenCalledTimes(4)
  store.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(api.downloadMask).toHaveBeenCalledTimes(5)
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  expect(api.submitCutout).toHaveBeenCalledTimes(1)
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state).toMatchObject({ maskPath: 'recovered.png', job: null, error: null })
})

test('a successful hidden download is consumed once when the photo page returns', async () => {
  const { api, store, releaseFile } = setup()
  const download = deferred<string>()
  api.getCutout.mockResolvedValue({ status: 'done' })
  api.downloadMask.mockReturnValue(download.promise)
  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  store.pause()
  download.resolve('ready.png')
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.maskPath).toBeNull()
  store.resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.maskPath).toBe('ready.png')
  expect(api.downloadMask).toHaveBeenCalledTimes(1)
  expect(api.deleteCutout).toHaveBeenCalledExactlyOnceWith('j1')
  expect(releaseFile).not.toHaveBeenCalled()
})

test('missing jobs expire and cannot trigger manual polling or downloading', async () => {
  const { api, store } = setup()
  api.getCutout.mockRejectedValue({ code: 'JOB_NOT_FOUND' })
  await store.submit()
  await vi.advanceTimersByTimeAsync(0)
  store.retry()
  expect(store.state).toMatchObject({ job: null, error: expiredMessage })
  expect(api.getCutout).toHaveBeenCalledTimes(1)
  expect(api.downloadMask).not.toHaveBeenCalled()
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
