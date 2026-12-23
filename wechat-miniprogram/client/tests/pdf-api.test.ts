import { URL } from 'node:url'
import { installWxMock } from './wx-mock'

afterEach(() => vi.unstubAllGlobals())

test('uses distinct authenticated routes for source thumbnails, stop and purge', async () => {
  const wxMock = installWxMock()
  const api = await import('../miniprogram/services/pdf-api')
  const status = { status: 'cancelled', done: 0, pages: [], total: 3 }
  wxMock.downloadFile.mockImplementation(({ success }) => success({ statusCode: 200, tempFilePath: 'page.jpg' }))
  wxMock.request.mockImplementationOnce(({ success }) => success({ statusCode: 200, data: status }))
    .mockImplementationOnce(({ success }) => success({ statusCode: 204 }))
  await expect(api.downloadPdfSourceThumbnail('f/2', 4)).resolves.toBe('page.jpg')
  expect(wxMock.downloadFile.mock.calls[0][0]).toMatchObject({
    url: 'http://localhost:8000/v1/pdf/files/f%2F2/pages/4/thumbnail', header: { Authorization: 'Bearer cached-token' },
  })
  await expect(api.cancelPdfJob('j/2')).resolves.toEqual(status)
  await api.deletePdfJob('j/2')
  expect(wxMock.request.mock.calls.map(([o]) => [o.method, o.url])).toEqual([
    ['POST', 'http://localhost:8000/v1/pdf/jobs/j%2F2/cancel'],
    ['DELETE', 'http://localhost:8000/v1/pdf/jobs/j%2F2?purge=true'],
  ])
})

test('page and long thumbnails use authenticated downloads with the job ID encoded', async () => {
  const wxMock = installWxMock()
  const api = await import('../miniprogram/services/pdf-api')
  wxMock.downloadFile.mockImplementation(({ success }) => success({ statusCode: 200, tempFilePath: 'small.jpg' }))

  await expect(api.downloadPdfThumbnail('job/1', 6)).resolves.toBe('small.jpg')
  await expect(api.downloadPdfThumbnail('job/1')).resolves.toBe('small.jpg')

  expect(wxMock.downloadFile.mock.calls.map(([o]) => [new URL(o.url).pathname, o.header?.Authorization])).toEqual([
    ['/v1/pdf/jobs/job%2F1/pages/6/thumbnail', 'Bearer cached-token'],
    ['/v1/pdf/jobs/job%2F1/long/thumbnail', 'Bearer cached-token'],
  ])
})

test('PDF requests use the distinct file and job routes', async () => {
  const wxMock = installWxMock()
  const api = await import('../miniprogram/services/pdf-api')
  const options = { mode: 'long', format: 'jpeg', width: 1200, gap: 20, dpi: 150, pages: '1-2' } as const
  const job = { jobId: 'job1', position: 1, total: 2 }
  const status = { status: 'done', done: 2, total: 2, pages: [], long: { width: 1200, height: 3200, bytes: 64000 } }
  wxMock.uploadFile.mockImplementation(({ success }) => success({
    statusCode: 201, data: JSON.stringify({ fileId: 'file1', encrypted: true, pageCount: null }),
  }))
  wxMock.request
    .mockImplementationOnce(({ success }) => success({ statusCode: 200, data: { pageCount: 2 } }))
    .mockImplementationOnce(({ success }) => success({ statusCode: 202, data: job }))
    .mockImplementationOnce(({ success }) => success({ statusCode: 200, data: status }))
    .mockImplementation(({ success }) => success({ statusCode: 204 }))
  wxMock.downloadFile
    .mockImplementationOnce(({ success }) => success({ statusCode: 200, tempFilePath: 'page.jpg' }))
    .mockImplementationOnce(({ success }) => success({ statusCode: 200, tempFilePath: 'long.jpg' }))

  await expect(api.uploadPdf('doc.pdf')).resolves.toEqual({ fileId: 'file1', encrypted: true, pageCount: null })
  await expect(api.unlockPdf('file1', 'password')).resolves.toEqual({ pageCount: 2 })
  await expect(api.createPdfJob('file1', options)).resolves.toEqual(job)
  await expect(api.getPdfJob('job1')).resolves.toEqual(status)
  await expect(api.downloadPdfPage('job1', 2)).resolves.toBe('page.jpg')
  await expect(api.downloadPdfLong('job1')).resolves.toBe('long.jpg')
  await expect(api.deletePdfJob('job1')).resolves.toBeUndefined()
  await expect(api.deletePdfFile('file1')).resolves.toBeUndefined()

  expect(wxMock.uploadFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: 'http://localhost:8000/v1/pdf/files', filePath: 'doc.pdf', name: 'file',
  }))
  expect(wxMock.request.mock.calls.map(([o]) => [o.method, new URL(o.url).pathname, o.data])).toEqual([
    ['POST', '/v1/pdf/files/file1/unlock', { password: 'password' }],
    ['POST', '/v1/pdf/files/file1/jobs', options],
    ['GET', '/v1/pdf/jobs/job1', undefined],
    ['DELETE', '/v1/pdf/jobs/job1', undefined],
    ['DELETE', '/v1/pdf/files/file1', undefined],
  ])
  expect(wxMock.downloadFile.mock.calls.map(([o]) => [new URL(o.url).pathname, o.header?.Authorization])).toEqual([
    ['/v1/pdf/jobs/job1/pages/2', 'Bearer cached-token'],
    ['/v1/pdf/jobs/job1/long', 'Bearer cached-token'],
  ])
})

test('long-image limit keeps the server message and suggested width', async () => {
  const wxMock = installWxMock()
  const api = await import('../miniprogram/services/pdf-api')
  wxMock.request.mockImplementation(({ success }) => success({
    statusCode: 422,
    data: { error: { code: 'LONG_IMAGE_TOO_LARGE', message: '请将长图宽度改为 720 px。', suggestedMaxWidth: 720 } },
  }))

  await expect(api.createPdfJob('file1', { mode: 'long', format: 'png' })).rejects.toMatchObject({
    code: 'LONG_IMAGE_TOO_LARGE', status: 422, message: '请将长图宽度改为 720 px。', extra: { suggestedMaxWidth: 720 },
  })
})
