import { installWxMock } from './wx-mock'

const quotaPath = '/v1/me/quota'
const rejectedToken = {
  statusCode: 401,
  data: { error: { code: 'AUTH_INVALID', message: '登录已过期，请重新打开小程序。' } },
}
const loginResponse = { statusCode: 200, data: { token: 'fresh-token', expiresAt: '2026-12-06T00:00:00Z' } }

let wxMock: ReturnType<typeof installWxMock>
let http: typeof import('../miniprogram/services/http')

beforeEach(async () => {
  vi.resetModules()
  wxMock = installWxMock()
  http = await import('../miniprogram/services/http')
})

afterEach(() => vi.unstubAllGlobals())

test('http relogins once then gives up', async () => {
  wxMock.request.mockImplementation(({ url, success }) => {
    success(url.endsWith('/v1/auth/login') ? loginResponse : rejectedToken)
  })

  await expect(http.request({ method: 'GET', path: quotaPath })).rejects.toMatchObject({
    code: 'AUTH_INVALID', status: 401, message: '登录已过期，请重新打开小程序。',
  })
  expect(wxMock.login).toHaveBeenCalledTimes(1)
  expect(wxMock.request.mock.calls.map(([o]) => [o.method, o.url, o.header?.Authorization])).toEqual([
    ['GET', `http://localhost:8000${quotaPath}`, 'Bearer cached-token'],
    ['POST', 'http://localhost:8000/v1/auth/login', undefined],
    ['GET', `http://localhost:8000${quotaPath}`, 'Bearer fresh-token'],
  ])
  expect(wxMock.request.mock.calls[1][0].data).toEqual({ code: 'wx-code' })
  expect(wxMock.setStorageSync).toHaveBeenCalledExactlyOnceWith('dise.token', 'fresh-token')
})

test('concurrent requests share one login', async () => {
  wxMock.request.mockImplementation(({ url, header, success }) => {
    if (url.endsWith('/v1/auth/login')) success(loginResponse)
    else if (header?.Authorization === 'Bearer cached-token') success(rejectedToken)
    else success({ statusCode: 200, data: { ok: true } })
  })

  await expect(Promise.all([
    http.request({ method: 'GET', path: quotaPath }),
    http.request({ method: 'GET', path: quotaPath }),
  ])).resolves.toEqual([{ ok: true }, { ok: true }])
  expect(wxMock.login).toHaveBeenCalledTimes(1)
  expect(wxMock.request).toHaveBeenCalledTimes(5)
})

test('a late 401 reuses the token already refreshed by another request', async () => {
  const oldRequests: (() => void)[] = []
  wxMock.request.mockImplementation(({ url, header, success }) => {
    if (url.endsWith('/v1/auth/login')) success(loginResponse)
    else if (header?.Authorization === 'Bearer cached-token') oldRequests.push(() => success(rejectedToken))
    else success({ statusCode: 200, data: { ok: true } })
  })

  const first = http.request({ method: 'GET', path: quotaPath })
  const second = http.request({ method: 'GET', path: quotaPath })
  await vi.waitFor(() => expect(oldRequests).toHaveLength(2))
  oldRequests[0]()
  await expect(first).resolves.toEqual({ ok: true })
  oldRequests[1]()
  await expect(second).resolves.toEqual({ ok: true })
  expect(wxMock.login).toHaveBeenCalledTimes(1)
})

test('an unauthenticated 401 is returned without starting login', async () => {
  wxMock.request.mockImplementation(({ success }) => success(rejectedToken))

  await expect(http.request({ method: 'POST', path: '/v1/auth/login', auth: false, data: { code: 'used' } }))
    .rejects.toMatchObject({ code: 'AUTH_INVALID', status: 401 })
  expect(wxMock.request).toHaveBeenCalledTimes(1)
  expect(wxMock.login).not.toHaveBeenCalled()
  expect(wxMock.getStorageSync).not.toHaveBeenCalled()
})

test('network failure maps to NETWORK', async () => {
  wxMock.request.mockImplementation(({ fail }) => fail({ errMsg: 'request:fail timeout' }))

  await expect(http.request({ method: 'GET', path: quotaPath })).rejects.toMatchObject({
    code: 'NETWORK', status: 0, message: '网络连接失败，请检查网络后重试。',
  })
  expect(wxMock.login).not.toHaveBeenCalled()
})

test('download discards unreadable error files and leaves successful images to the caller', async () => {
  const unlink = vi.fn()
  const readFile = vi.fn(({ fail }: WechatMiniprogram.ReadFileOption) => {
    fail?.({ errCode: 1300005, errMsg: 'readFile:fail Input/output error' })
  })
  Object.assign(wxMock, { getFileSystemManager: () => ({ readFile, unlink }) })
  wxMock.downloadFile
    .mockImplementationOnce(({ success }) => success({ statusCode: 404, tempFilePath: 'missing.json' }))
    .mockImplementationOnce(({ success }) => success({ statusCode: 200, tempFilePath: 'original.png' }))

  await expect(http.download('/thumbnail')).rejects.toMatchObject({ code: 'JOB_NOT_FOUND', status: 404 })
  await expect(http.download('/original')).resolves.toBe('original.png')
  expect(readFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'missing.json' }))
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'missing.json' }))
})

test('upload parses JSON errors and preserves the supplied message and fields', async () => {
  wxMock.uploadFile.mockImplementation(({ success }) => success({
    statusCode: 429,
    data: JSON.stringify({ error: { code: 'QUOTA_EXCEEDED', message: '今天的免费次数已用完，明天 0 点恢复。', resetAt: 'midnight' } }),
  }))

  await expect(http.upload('/v1/cutout/jobs', 'photo.jpg', 'image')).rejects.toMatchObject({
    code: 'QUOTA_EXCEEDED', status: 429, message: '今天的免费次数已用完，明天 0 点恢复。', extra: { resetAt: 'midnight' },
  })
  expect(wxMock.uploadFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    filePath: 'photo.jpg', name: 'image', header: { Authorization: 'Bearer cached-token' },
  }))
  expect(wxMock.login).not.toHaveBeenCalled()
})

test('a failed refresh releases the shared login for a later attempt', async () => {
  wxMock.getStorageSync.mockReturnValueOnce(undefined)
  wxMock.request.mockImplementationOnce(({ fail }) => fail({ errMsg: 'request:fail timeout' }))
  wxMock.request.mockImplementationOnce(({ success }) => success(loginResponse))
  const { ensureToken, relogin } = await import('../miniprogram/services/auth')

  const first = ensureToken()
  expect(relogin()).toBe(first)
  await expect(first).rejects.toMatchObject({ code: 'NETWORK' })
  await expect(relogin()).resolves.toBe('fresh-token')
  expect(wxMock.login).toHaveBeenCalledTimes(2)
  await expect(ensureToken()).resolves.toBe('fresh-token')
})
