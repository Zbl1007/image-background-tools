import { PdfStore } from '../miniprogram/pages/pdf/store'
import type { saveToAlbum } from '../miniprogram/services/album'
import type * as PdfApi from '../miniprogram/services/pdf-api'

vi.mock('../miniprogram/services/pdf-api', () => ({}))

const source = { path: 'source.pdf', name: '六页.pdf', size: 8192 }
const uploaded = { fileId: 'f1', pageCount: 6, encrypted: false }
const pages = [1, 2, 3].map((page) => ({ page, width: 1200, height: 1800, bytes: page * 1024 }))
const long = { width: 900, height: 3600, bytes: 8192 }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const api = {
    uploadPdf: vi.fn<typeof PdfApi.uploadPdf>().mockResolvedValue(uploaded),
    unlockPdf: vi.fn<typeof PdfApi.unlockPdf>().mockResolvedValue({ pageCount: 6 }),
    createPdfJob: vi.fn<typeof PdfApi.createPdfJob>().mockResolvedValue({ jobId: 'j1', position: 2, total: 3 }),
    getPdfJob: vi.fn<typeof PdfApi.getPdfJob>()
      .mockResolvedValue({ status: 'running', done: 0, total: 3, pages: [] }),
    downloadPdfPage: vi.fn<typeof PdfApi.downloadPdfPage>().mockImplementation(async (_, page) => `page-${page}.png`),
    downloadPdfLong: vi.fn<typeof PdfApi.downloadPdfLong>().mockResolvedValue('long.png'),
    deletePdfJob: vi.fn<typeof PdfApi.deletePdfJob>().mockResolvedValue(undefined),
    deletePdfFile: vi.fn<typeof PdfApi.deletePdfFile>().mockResolvedValue(undefined),
  }
  const media = {
    chooseOnePdf: vi.fn().mockResolvedValue(source),
    releaseTempFile: vi.fn<(path: string) => void>(),
    saveToAlbum: vi.fn<typeof saveToAlbum>().mockResolvedValue('saved'),
    previewImage: vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined),
    shareImageFile: vi.fn<(path: string, name: string) => Promise<void>>().mockResolvedValue(undefined),
    makeThumbnail: vi.fn<(path: string, dimensions: PdfApi.PdfImageInfo) => Promise<string>>()
      .mockResolvedValue('thumb.jpg'),
  }
  const store = new PdfStore(api, media)
  return { api, media, store }
}

async function completePages({ api, store }: ReturnType<typeof setup>) {
  await store.choose()
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages })
  await store.start()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('uploads the selected PDF and opens the password prompt for a locked file', async () => {
  const { api, media, store } = setup()
  api.uploadPdf.mockResolvedValue({ ...uploaded, encrypted: true, pageCount: null })

  await store.choose()
  await store.start()

  expect(api.uploadPdf).toHaveBeenCalledExactlyOnceWith(source.path)
  expect(media.releaseTempFile).toHaveBeenCalledExactlyOnceWith(source.path)
  expect(store.state).toMatchObject({
    file: { id: 'f1', encrypted: true, pageCount: null, name: source.name },
    needsPassword: true, mode: 'pages', format: 'png', dpi: 200, width: 1200, gap: 0, range: null,
  })
  expect(api.createPdfJob).not.toHaveBeenCalled()
})

test('shows the wrong password message and allows another attempt', async () => {
  const { api, store } = setup()
  const message = '密码不正确，请重新输入。'
  api.uploadPdf.mockResolvedValue({ ...uploaded, encrypted: true, pageCount: null })
  api.unlockPdf.mockRejectedValueOnce({ code: 'PDF_PASSWORD_WRONG', message })
  await store.choose()

  await store.unlock('wrong')
  expect(store.state).toMatchObject({ needsPassword: true, error: message, file: { pageCount: null } })

  await store.unlock('1234')
  expect(api.unlockPdf.mock.calls).toEqual([['f1', 'wrong'], ['f1', '1234']])
  expect(store.state).toMatchObject({ needsPassword: false, error: null, file: { encrypted: true, pageCount: 6 } })
  expect(JSON.stringify(store.state)).not.toContain('1234')
})

test('checks the 50 MB PDF upload limit before sending the file', async () => {
  const { api, media, store } = setup()
  media.chooseOnePdf.mockResolvedValueOnce({ ...source, size: 50_000_001 })
  await store.choose()
  expect(api.uploadPdf).not.toHaveBeenCalled()
  expect(store.state.error).toBe('文件太大，请换一个较小的文件。')
  expect(media.releaseTempFile).toHaveBeenCalledExactlyOnceWith(source.path)

  media.chooseOnePdf.mockResolvedValueOnce({ ...source, size: 50_000_000 })
  await store.choose()
  expect(api.uploadPdf).toHaveBeenCalledExactlyOnceWith(source.path)
  expect(store.state.error).toBeNull()
})

test.each([
  ['0, 7', 6, '页码须在 1–6 之间，范围须从小到大。'],
  ['1--3', 6, '页码格式不正确，请使用 1-3, 5 这样的写法。'],
  ['', 6, '请填写页码，例如 1-3, 5。'],
  [null, 101, '每次最多转换 100 页，请用「指定页码」分批转换。'],
] as const)('blocks invalid page selection %j before making a request', async (range, pageCount, message) => {
  const { api, store } = setup()
  api.uploadPdf.mockResolvedValue({ ...uploaded, pageCount })
  await store.choose()
  await store.setOptions({ range })

  await store.start()

  expect(api.createPdfJob).not.toHaveBeenCalled()
  expect(store.state.error).toBe(message)
})

test('converts pages 1 to 3 with the chosen format and DPI', async () => {
  const { api, store } = setup()
  await store.choose()
  await store.setOptions({ range: '1-3', format: 'jpeg', dpi: 150 })
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages })

  await store.start()
  await vi.advanceTimersByTimeAsync(0)

  expect(api.createPdfJob).toHaveBeenCalledExactlyOnceWith('f1', {
    mode: 'pages', format: 'jpeg', dpi: 150, pages: '1-3',
  })
  expect(store.state).toMatchObject({ job: { id: 'j1', status: 'done', done: 3, total: 3 }, results: pages })
})

test('offers the suggested width with the server message and uses it on retry', async () => {
  const { api, store } = setup()
  const message = '长图超过高度 20000 px 或总计 2400 万像素的上限。可将宽度调为 900 px 或更小，也可减少页数或间距。'
  api.createPdfJob.mockRejectedValueOnce({
    code: 'LONG_IMAGE_TOO_LARGE', status: 422, message, extra: { suggestedMaxWidth: 900 },
  })
  await store.choose()
  await store.setOptions({ mode: 'long', gap: 24, range: '1-3' })

  await store.start()
  expect(store.state).toMatchObject({ error: message, suggestedMaxWidth: 900, width: 1200, job: null })
  await store.applySuggestedWidth()
  expect(store.state).toMatchObject({ error: null, suggestedMaxWidth: null, width: 900 })
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages: [], long })
  await store.start()
  await vi.advanceTimersByTimeAsync(0)

  expect(api.createPdfJob.mock.calls).toEqual([1200, 900].map((width) => [
    'f1', { mode: 'long', format: 'png', dpi: 200, width, gap: 24, pages: '1-3' },
  ]))
  expect(store.state.long).toEqual(long)
})

test('keeps the server message when no long-image width can fit', async () => {
  const { api, store } = setup()
  const message = '长图超过高度 20000 px 或总计 2400 万像素的上限。请减少页数或页间距后重试。'
  api.createPdfJob.mockRejectedValueOnce({
    code: 'LONG_IMAGE_TOO_LARGE', message, extra: { suggestedMaxWidth: 0 },
  })
  await store.choose()
  await store.setOptions({ mode: 'long' })
  await store.start()

  expect(store.state).toMatchObject({ error: message, suggestedMaxWidth: null, width: 1200 })
})

test('cancels conversion and keeps all pages published before the server cancellation', async () => {
  const { api, media, store } = setup()
  await store.choose()
  api.getPdfJob.mockResolvedValue({ status: 'running', done: 1, total: 3, pages: pages.slice(0, 1) })
  api.deletePdfJob.mockImplementationOnce(async () => {
    api.getPdfJob.mockResolvedValue({ status: 'cancelled', done: 2, total: 3, pages: pages.slice(0, 2) })
  })
  await store.start()
  await vi.advanceTimersByTimeAsync(0)

  await store.cancel()
  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j1')
  expect(store.state).toMatchObject({
    job: { id: 'j1', status: 'cancelled', done: 2, total: 3 },
    results: pages.slice(0, 2),
  })
  const pollCount = api.getPdfJob.mock.calls.length
  await vi.advanceTimersByTimeAsync(6000)
  expect(api.getPdfJob).toHaveBeenCalledTimes(pollCount)
  expect(api.deletePdfFile).not.toHaveBeenCalled()

  await store.saveOne(2)
  expect(api.downloadPdfPage).toHaveBeenCalledExactlyOnceWith('j1', 2)
  expect(media.saveToAlbum).toHaveBeenCalledExactlyOnceWith('page-2.png')
  expect(media.releaseTempFile).toHaveBeenCalledWith('page-2.png')
})

test('keeps completed results when the job finishes before the cancellation request', async () => {
  const { api, store } = setup()
  await store.choose()
  await store.start()
  await vi.advanceTimersByTimeAsync(0)
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages })

  await store.cancel()

  expect(api.deletePdfJob).not.toHaveBeenCalled()
  expect(store.state).toMatchObject({ job: { status: 'done', done: 3 }, results: pages })
})

test('continues polling and shows why cancellation failed', async () => {
  const { api, store } = setup()
  const message = '网络连接失败，请检查网络后重试。'
  api.deletePdfJob.mockRejectedValueOnce({ code: 'NETWORK', message })
  await store.choose()
  await store.start()
  await vi.advanceTimersByTimeAsync(0)
  const pollCount = api.getPdfJob.mock.calls.length

  await store.cancel()
  await vi.advanceTimersByTimeAsync(1500)

  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j1')
  expect(api.getPdfJob.mock.calls.length).toBeGreaterThan(pollCount + 1)
  expect(store.state).toMatchObject({ job: { status: 'running' }, cancelling: false, error: message })
})

test('removes stale page metadata when the server reports that the result expired', async () => {
  const { api, store } = setup()
  api.getPdfJob
    .mockResolvedValueOnce({ status: 'running', done: 1, total: 3, pages: pages.slice(0, 1) })
    .mockResolvedValueOnce({ status: 'expired', done: 3, total: 3, pages })
  await store.choose()
  await store.start()
  await vi.advanceTimersByTimeAsync(1500)

  expect(store.state).toMatchObject({
    job: { status: 'expired' }, results: [], error: '结果已过期，请重新处理。',
  })
  await store.saveOne(1)
  expect(api.downloadPdfPage).not.toHaveBeenCalled()
})

test('saves in order, stops at a denial, releases each download, and resumes at the failed page', async () => {
  const env = setup()
  const { api, media, store } = env
  await completePages(env)
  const steps: string[] = []
  const permission = deferred<'denied'>()
  api.downloadPdfPage.mockImplementation(async (_, page) => {
    steps.push(`download ${page}`)
    return `page-${page}.png`
  })
  media.saveToAlbum.mockImplementation((path) => {
    steps.push(`save ${path}`)
    return path === 'page-2.png' ? permission.promise : Promise.resolve('saved')
  })
  media.releaseTempFile.mockImplementation((path) => { steps.push(`release ${path}`) })

  const saving = store.saveAll()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.state.saving).toEqual({ done: 1, total: 3 })
  expect(steps).toEqual(['download 1', 'save page-1.png', 'release page-1.png', 'download 2', 'save page-2.png'])
  permission.resolve('denied')
  await saving

  expect(store.state).toMatchObject({
    imageAction: null, saving: { done: 1, total: 3 }, error: '请在设置中允许写入相册后重试。',
  })
  expect(api.downloadPdfPage.mock.calls).toEqual([['j1', 1], ['j1', 2]])
  expect(steps[steps.length - 1]).toBe('release page-2.png')

  media.saveToAlbum.mockResolvedValue('saved')
  await store.saveAll()
  expect(api.downloadPdfPage.mock.calls).toEqual([['j1', 1], ['j1', 2], ['j1', 2], ['j1', 3]])
  expect(store.state.saving).toEqual({ done: 3, total: 3 })
})

test('changing options invalidates the old job and releases its thumbnail and preview', async () => {
  const env = setup()
  const { api, media, store } = env
  await completePages(env)
  await store.loadThumbnail(1)
  await store.preview(2)
  expect(store.state.results[0].localPath).toBe('thumb.jpg')
  expect(media.previewImage).toHaveBeenCalledExactlyOnceWith('page-2.png')

  await store.setOptions({ dpi: 300 })

  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j1')
  expect(api.deletePdfFile).not.toHaveBeenCalled()
  expect(store.state).toMatchObject({ dpi: 300, job: null, results: [], long: null, saving: null, file: { id: 'f1' } })
  expect(media.releaseTempFile.mock.calls).toEqual([
    [source.path], ['page-1.png'], ['thumb.jpg'], ['page-2.png'],
  ])
})

test('keeps existing results on picker cancellation and deletes them when a new PDF is selected', async () => {
  const { api, media, store } = setup()
  await store.choose()
  await store.setOptions({ range: '1-3' })
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages })
  await store.start()
  await vi.advanceTimersByTimeAsync(0)
  media.chooseOnePdf.mockRejectedValueOnce(new Error('chooseMessageFile:fail cancel'))
  await store.choose()
  expect(store.state).toMatchObject({ file: { id: 'f1' }, job: { id: 'j1' }, results: pages, error: null })
  expect(api.deletePdfJob).not.toHaveBeenCalled()

  media.chooseOnePdf.mockResolvedValueOnce({ ...source, path: 'next.pdf', name: '另一个.pdf' })
  api.uploadPdf.mockResolvedValueOnce({ ...uploaded, fileId: 'f2' })
  await store.choose()

  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j1')
  expect(api.deletePdfFile).toHaveBeenCalledExactlyOnceWith('f1')
  expect(store.state).toMatchObject({ file: { id: 'f2', name: '另一个.pdf' }, job: null, range: null, results: [] })
})

test('pauses polling while hidden, resumes immediately, and retries a network failure', async () => {
  const { api, store } = setup()
  await store.choose()
  const request = deferred<{ jobId: string; position: number; total: number }>()
  api.createPdfJob.mockReturnValue(request.promise)
  const starting = store.start()
  await store.start()
  store.pause()
  request.resolve({ jobId: 'j1', position: 2, total: 3 })
  await starting
  expect(api.createPdfJob).toHaveBeenCalledTimes(1)
  expect(api.getPdfJob).not.toHaveBeenCalled()

  api.getPdfJob.mockRejectedValueOnce({ code: 'NETWORK' })
  store.resume()
  await vi.advanceTimersByTimeAsync(1499)
  expect(api.getPdfJob).toHaveBeenCalledTimes(1)
  expect(store.state).toMatchObject({ job: { status: 'queued', position: 2 }, error: null })
  await vi.advanceTimersByTimeAsync(1)
  expect(api.getPdfJob).toHaveBeenCalledTimes(2)
  expect(store.state.job?.status).toBe('running')
  store.pause()
  await vi.advanceTimersByTimeAsync(3000)
  expect(api.getPdfJob).toHaveBeenCalledTimes(2)
  store.resume()
  expect(api.getPdfJob).toHaveBeenCalledTimes(3)
})

test('downloads the original long image for preview, album saving, and forwarding', async () => {
  const { api, media, store } = setup()
  await store.choose()
  await store.setOptions({ mode: 'long', format: 'jpeg' })
  api.getPdfJob.mockResolvedValue({ status: 'done', done: 3, total: 3, pages: [], long })
  api.downloadPdfLong.mockResolvedValueOnce('preview.jpg').mockResolvedValueOnce('save.jpg').mockResolvedValueOnce('share.jpg')
  await store.start()
  await vi.advanceTimersByTimeAsync(0)

  await store.preview()
  expect(media.previewImage).toHaveBeenCalledExactlyOnceWith('preview.jpg')
  expect(media.releaseTempFile).not.toHaveBeenCalledWith('preview.jpg')
  await store.saveLong()
  expect(media.saveToAlbum).toHaveBeenCalledExactlyOnceWith('save.jpg')
  expect(media.releaseTempFile).toHaveBeenCalledWith('save.jpg')
  await store.shareLong()
  expect(media.shareImageFile).toHaveBeenCalledExactlyOnceWith('share.jpg', 'PDF 长图.jpg')
  expect(media.releaseTempFile).toHaveBeenCalledWith('share.jpg')
  expect(api.downloadPdfLong.mock.calls).toEqual([['j1'], ['j1'], ['j1']])

  await store.reset()
  expect(media.releaseTempFile).toHaveBeenCalledWith('preview.jpg')
})

test('reset stops the running job and deletes both server resources', async () => {
  const { api, store } = setup()
  await store.choose()
  await store.start()
  await vi.advanceTimersByTimeAsync(0)

  await store.reset()
  await vi.advanceTimersByTimeAsync(6000)

  expect(api.getPdfJob).toHaveBeenCalledTimes(1)
  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j1')
  expect(api.deletePdfFile).toHaveBeenCalledExactlyOnceWith('f1')
  expect(api.deletePdfJob.mock.invocationCallOrder[0]).toBeLessThan(api.deletePdfFile.mock.invocationCallOrder[0])
  expect(store.state).toMatchObject({ job: null, file: null, results: [], long: null, saving: null })
})

test('reset cleans up a job ID that arrives after leaving', async () => {
  const { api, store } = setup()
  await store.choose()
  const creation = deferred<{ jobId: string; position: number; total: number }>()
  api.createPdfJob.mockReturnValue(creation.promise)
  const starting = store.start()
  await store.reset()
  creation.resolve({ jobId: 'j-late', position: 1, total: 1 })
  await starting

  expect(api.getPdfJob).not.toHaveBeenCalled()
  expect(api.deletePdfJob).toHaveBeenCalledExactlyOnceWith('j-late')
  expect(api.deletePdfFile).toHaveBeenCalledExactlyOnceWith('f1')
  expect(store.state.job).toBeNull()
})

test('reset removes a PDF that finishes uploading after leaving', async () => {
  const { api, media, store } = setup()
  const upload = deferred<PdfApi.PdfFile>()
  api.uploadPdf.mockReturnValue(upload.promise)
  const choosing = store.choose()
  await vi.advanceTimersByTimeAsync(0)
  await store.reset()
  upload.resolve(uploaded)
  await choosing

  expect(api.deletePdfFile).toHaveBeenCalledExactlyOnceWith('f1')
  expect(media.releaseTempFile).toHaveBeenCalledExactlyOnceWith(source.path)
  expect(store.state.file).toBeNull()
})

test('reset releases a late album download without opening the album or restoring progress', async () => {
  const env = setup()
  const { api, media, store } = env
  await completePages(env)
  const download = deferred<string>()
  api.downloadPdfPage.mockReturnValue(download.promise)
  const saving = store.saveAll()
  await store.reset()
  download.resolve('late.png')
  await saving

  expect(media.saveToAlbum).not.toHaveBeenCalled()
  expect(media.releaseTempFile).toHaveBeenCalledWith('late.png')
  expect(store.state).toMatchObject({ results: [], saving: null, imageAction: null })
})
