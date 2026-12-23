import { installWxMock } from './wx-mock'

let wxMock: ReturnType<typeof installWxMock>
let api: typeof import('../miniprogram/services/cutout-api')

beforeEach(async () => {
  vi.resetModules()
  wxMock = installWxMock()
  api = await import('../miniprogram/services/cutout-api')
})

afterEach(() => vi.unstubAllGlobals())

test('cutout download sends bearer header', async () => {
  wxMock.downloadFile.mockImplementation(({ success }) => success({ statusCode: 200, tempFilePath: 'mask.png' }))

  await expect(api.downloadMask('job1')).resolves.toBe('mask.png')
  expect(wxMock.downloadFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: 'http://localhost:8000/v1/cutout/jobs/job1/mask', header: { Authorization: 'Bearer cached-token' },
  }))
})

test('cutout download retries a 401 with the refreshed bearer token', async () => {
  wxMock.downloadFile.mockImplementationOnce(({ success }) => success({ statusCode: 401 }))
  wxMock.downloadFile.mockImplementationOnce(({ success }) => success({ statusCode: 200, tempFilePath: 'mask.png' }))
  wxMock.request.mockImplementation(({ success }) => success({ statusCode: 200, data: { token: 'fresh-token' } }))

  await expect(api.downloadMask('job1')).resolves.toBe('mask.png')
  expect(wxMock.login).toHaveBeenCalledTimes(1)
  expect(wxMock.downloadFile.mock.calls.map(([o]) => o.header)).toEqual([
    { Authorization: 'Bearer cached-token' }, { Authorization: 'Bearer fresh-token' },
  ])
})

test('cutout download reads the error body written to a temporary file', async () => {
  wxMock.downloadFile.mockImplementation(({ success }) => success({ statusCode: 410, tempFilePath: 'error.json' }))
  const readFile = vi.fn(({ success }: WechatMiniprogram.ReadFileOption) => success?.({
    data: JSON.stringify({ error: { code: 'JOB_EXPIRED', message: '结果已过期，请重新处理。' } }), errMsg: 'readFile:ok',
  }))
  const unlink = vi.fn()
  Object.assign(wxMock, { getFileSystemManager: () => ({ readFile, unlink }) })

  await expect(api.downloadMask('job1')).rejects.toMatchObject({
    code: 'JOB_EXPIRED', status: 410, message: '结果已过期，请重新处理。',
  })
  expect(readFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'error.json', encoding: 'utf8' }))
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'error.json' }))
  expect(readFile.mock.invocationCallOrder[0]).toBeLessThan(unlink.mock.invocationCallOrder[0])
})

test('cutout submission parses the job and deletion accepts an empty 204 response', async () => {
  wxMock.uploadFile.mockImplementation(({ success }) => success({
    statusCode: 202, data: JSON.stringify({ jobId: 'job1', position: 2, status: 'queued' }),
  }))
  wxMock.request.mockImplementation(({ success }) => success({ statusCode: 204, data: '' }))

  await expect(api.submitCutout('photo.jpg')).resolves.toEqual({ jobId: 'job1', position: 2 })
  await expect(api.deleteCutout('job1')).resolves.toBeUndefined()
  expect(wxMock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    method: 'DELETE', url: 'http://localhost:8000/v1/cutout/jobs/job1',
  }))
})
