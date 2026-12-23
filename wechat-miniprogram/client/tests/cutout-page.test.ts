import { readFileSync } from 'node:fs'
import { onTestFinished } from 'vitest'
import { registerWorkCanvas, unregisterWorkCanvas } from '../miniprogram/services/canvas'
import { cutoutStore } from '../miniprogram/pages/cutout/store'
import { encodeSpec, describeSpec } from '../miniprogram/core/photo-spec'
import { submitCutout, getCutout, downloadMask, deleteCutout } from '../miniprogram/services/cutout-api'
import { getQuota } from '../miniprogram/services/quota'

vi.mock('../miniprogram/services/cutout-api', () => ({
  submitCutout: vi.fn(), getCutout: vi.fn(), downloadMask: vi.fn(), deleteCutout: vi.fn(),
}))
vi.mock('../miniprogram/services/quota', () => ({ getQuota: vi.fn() }))

interface PortraitPage {
  data: { previewPath: string; split: number; view: string; color: string; shutter: number; busy: boolean; offeredSpec: string; specError: string;
    quotaText: string; photo: { original: { width: number; height: number } } }
  onLoad(options?: { spec: string }): void
  acceptSpec(): void
  dismissSpec(): void
  choosePhoto(): Promise<void>
  refreshQuota(): Promise<void>
  onShow(): void
  onHide(): void
  onCanvasReady(): void
  changeSplit(event: { detail: { value: number } }): void
  onUnload(): void
}

let definition: PortraitPage

beforeAll(async () => {
  vi.stubGlobal('Page', (page: PortraitPage) => { definition = page })
  await import('../miniprogram/pages/cutout/index')
  vi.unstubAllGlobals()
})

async function openPortrait(spec?: string) {
  const encode = vi.fn((opts: WechatMiniprogram.CanvasToTempFilePathOption) => {
    opts.success?.({ tempFilePath: 'preview.png', errMsg: 'ok' })
  })
  const unlink = vi.fn()
  const onAppShow = vi.fn<(callback: WechatMiniprogram.OnAppShowCallback) => void>()
  const offAppShow = vi.fn()
  vi.stubGlobal('wx', {
    onAppShow, offAppShow,
    chooseMedia: ({ success }: WechatMiniprogram.ChooseMediaOption) => success?.({
      tempFiles: [{ tempFilePath: 'phone.jpg' } as WechatMiniprogram.MediaFile], type: 'image', errMsg: 'ok',
    }),
    getImageInfo: ({ success }: WechatMiniprogram.GetImageInfoOption) => success?.({
      width: 3024, height: 4032, orientation: 'right', path: 'phone.jpg', type: 'jpeg', errMsg: 'ok',
    }),
    canvasToTempFilePath: encode,
    getFileSystemManager: () => ({ unlink, getFileInfo: ({ success }: WechatMiniprogram.GetFileInfoOption) => {
      success?.({ size: 200, digest: '', errMsg: 'ok' })
    } }),
  })
  const ctx = {
    clearRect: vi.fn(), drawImage: vi.fn(), putImageData: vi.fn(), scale: vi.fn(), transform: vi.fn(), fillRect: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray(640 * 800 * 4) }),
  }
  const sources: string[] = []
  const canvas = {
    getContext: () => ctx,
    createImage() {
      return {
        width: 640, height: 800, onload() {},
        set src(value: string) { sources.push(value); this.onload() },
      }
    },
  } as unknown as WechatMiniprogram.Canvas
  const page = {
    ...definition,
    data: { ...definition.data },
    setData(patch: object) { Object.assign(this.data, patch) },
  }
  registerWorkCanvas(canvas)
  onTestFinished(() => {
    page.onUnload()
    unregisterWorkCanvas(canvas)
    vi.unstubAllGlobals()
  })
  page.onLoad(spec === undefined ? undefined : { spec })
  page.onShow()
  page.onCanvasReady()
  await vi.waitFor(() => expect(page.data.previewPath).toBe('preview.png'))
  return { page, sources, encode, unlink, onAppShow, offAppShow }
}

test('a received spec is confirmed once before using the recipient’s photo, including a warm launch', async () => {
  const spec = { width: 295, height: 413, format: 'jpg', fit: 'cover', minKB: 10, limitKB: 20, color: '#438EDB' } as const
  const code = encodeSpec(spec)
  const { page, onAppShow, offAppShow, encode } = await openPortrait(code)
  const foreground = onAppShow.mock.calls[0][0]
  const reopen = (spec: string) => foreground({ path: 'pages/cutout/index', query: { spec } } as unknown as WechatMiniprogram.LaunchOptionsApp)
  expect(page.data.offeredSpec).toBe(describeSpec(spec))
  expect(cutoutStore.state.photo).toBeNull()
  expect(cutoutStore.state.job).toBeNull()
  page.acceptSpec()
  expect(page.data).toMatchObject({ offeredSpec: '', color: '#438EDB' })
  encode.mockImplementationOnce(({ success }) => success?.({ tempFilePath: 'work.jpg', errMsg: 'ok' }))
  await page.choosePhoto()
  await vi.waitFor(() => expect(page.data.photo).toMatchObject({ width: 2048, height: 1536, original: { width: 4032, height: 3024 } }))
  expect(cutoutStore.consumeSpec()).toEqual(spec)
  expect(cutoutStore.consumeSpec()).toBeNull()
  cutoutStore.setColor('#D94646')
  reopen(code)
  expect(page.data).toMatchObject({ offeredSpec: '', color: '#D94646' })
  reopen('broken')
  expect(page.data.specError).toContain('无效')
  expect(cutoutStore.state.photo?.path).toBe('work.jpg')
  const next = { ...spec, color: '#FFFFFF' }
  reopen(encodeSpec(next))
  expect(page.data.offeredSpec).toBe(describeSpec(next))
  page.dismissSpec()
  expect(page.data).toMatchObject({ offeredSpec: '', color: '#D94646' })
  expect(cutoutStore.consumeSpec()).toBeNull()
  page.onUnload()
  expect(offAppShow).toHaveBeenCalledExactlyOnceWith(foreground)
})

test('local photo selection never requests a quota, manual refresh clamps available uses and hides stale counts', async () => {
  vi.mocked(getQuota).mockClear()
  const { page } = await openPortrait()
  await cutoutStore.setPhoto({ path: 'work.jpg', width: 480, height: 600 })
  expect(getQuota).not.toHaveBeenCalled()
  vi.mocked(getQuota).mockResolvedValueOnce({ cutout: { used: 22, limit: 20 }, pdfJobs: { used: 3, limit: 10 },
    pdfPages: { used: 125, limit: 200 }, resetAt: '2026-12-13T00:00:00+08:00' })
  await page.refreshQuota()
  expect(page.data.quotaText).toContain('0 次')
  vi.mocked(getQuota).mockRejectedValueOnce({ code: 'NETWORK' })
  await page.refreshQuota()
  expect(page.data.quotaText).toBe('')
  expect(cutoutStore.state.photo?.path).toBe('work.jpg')
})

test.each(['cancel', 'replace', 'late upload'])('quota waits for the queued job refund on %s', async action => {
  vi.mocked(getQuota).mockClear()
  const { page } = await openPortrait()
  await cutoutStore.setPhoto({ path: 'first.jpg', width: 480, height: 600 })
  let finishUpload!: (job: { jobId: string; position: number }) => void
  let finishDelete!: () => void
  vi.mocked(submitCutout).mockReturnValueOnce(new Promise(resolve => { finishUpload = resolve }))
  vi.mocked(getCutout).mockResolvedValue({ status: 'queued', position: 1 })
  vi.mocked(deleteCutout).mockReturnValueOnce(new Promise(resolve => { finishDelete = resolve }))
  let used = 1
  vi.mocked(getQuota).mockImplementationOnce(async () => ({ cutout: { used, limit: 10 }, pdfJobs: { used: 0, limit: 5 },
    pdfPages: { used: 0, limit: 100 }, resetAt: '2026-12-13T00:00:00+08:00' }))

  const upload = cutoutStore.submit()
  const job = { jobId: `queued-${action}`, position: 1 }
  if (action !== 'late upload') {
    finishUpload(job)
    await upload
  }
  const cancel = action === 'replace'
    ? cutoutStore.setPhoto({ path: 'second.jpg', width: 480, height: 600 })
    : cutoutStore.cancel()
  if (action === 'late upload') finishUpload(job)
  await vi.waitFor(() => expect(deleteCutout).toHaveBeenCalledWith(job.jobId))
  expect(cutoutStore.busy).toBe(false)
  expect(getQuota).not.toHaveBeenCalled()
  used = 0
  finishDelete()
  await Promise.all([cancel, upload])
  await vi.waitFor(() => expect(page.data.quotaText).toBe('今日还可抠图 10 次'))
  expect(getQuota).toHaveBeenCalledTimes(1)
})

test('the example uses a single transparent preview for dragging, changing modes and trying colors', async () => {
  const { page, sources, encode, unlink } = await openPortrait()
  expect(sources).toEqual(['/assets/portrait.jpg', '/assets/portrait-mask.png'])
  for (const path of sources) {
    expect(readFileSync(new URL(`../miniprogram${path}`, import.meta.url)).length).toBeGreaterThan(1000)
  }
  page.changeSplit({ detail: { value: 72 } })
  cutoutStore.setColor('#438edb')
  expect(page.data).toMatchObject({ split: 72, color: '#438EDB', view: 'compare' })
  cutoutStore.setView('original')
  cutoutStore.setView('transparent')
  await cutoutStore.setPhoto({ path: 'user.jpg', width: 480, height: 852 })
  expect(page.data.previewPath).toBe('user.jpg')
  expect(encode).toHaveBeenCalledTimes(1)
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'preview.png' }))
})

test('keeps the previous foreground until a feather edit has finished encoding', async () => {
  cutoutStore.state = {
    ...cutoutStore.state, photo: { path: 'user.jpg', width: 640, height: 800 }, maskPath: 'user-mask.png',
  }
  const { page, encode, unlink } = await openPortrait()
  encode.mockImplementationOnce(() => {})
  cutoutStore.setFeather(2)
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(2))
  try {
    expect(page.data.previewPath).toBe('preview.png')
    expect(unlink).not.toHaveBeenCalled()
  } finally {
    encode.mock.calls[1][0].success?.({ tempFilePath: 'soft.png', errMsg: 'ok' })
  }
  await vi.waitFor(() => expect(page.data.previewPath).toBe('soft.png'))
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'preview.png' }))
})

test('ignores a late foreground after leaving the page and reverting the feather setting', async () => {
  const { page, encode, unlink } = await openPortrait()
  encode.mockImplementationOnce(() => {})
  cutoutStore.setFeather(1)
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(2))
  page.onHide()
  cutoutStore.setFeather(0)
  page.onShow()
  page.onCanvasReady()
  encode.mock.calls[1][0].success?.({ tempFilePath: 'stale.png', errMsg: 'ok' })
  await vi.waitFor(() => expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'stale.png' })))
  expect(page.data.previewPath).toBe('preview.png')
  expect(encode).toHaveBeenCalledTimes(2)
  expect(unlink).toHaveBeenCalledTimes(1)
})

test('the shutter opens once when a cutout arrives, and stays shut for a failed one or a feather edit', async () => {
  const { page } = await openPortrait()
  vi.mocked(deleteCutout).mockResolvedValue(undefined)
  await cutoutStore.setPhoto({ path: 'shot.jpg', width: 640, height: 800 })
  vi.mocked(submitCutout).mockResolvedValueOnce({ jobId: 'broken', position: 1 })
  vi.mocked(getCutout).mockResolvedValueOnce({ status: 'failed' })
  await cutoutStore.submit()
  await vi.waitFor(() => expect(page.data.busy).toBe(false))
  expect(page.data.shutter).toBe(0)

  vi.mocked(submitCutout).mockResolvedValueOnce({ jobId: 'ready', position: 1 })
  vi.mocked(getCutout).mockResolvedValueOnce({ status: 'done', mask: { width: 640, height: 800, bytes: 200, elapsedMs: 900 } })
  vi.mocked(downloadMask).mockResolvedValueOnce('mask.png')
  await cutoutStore.submit()
  await vi.waitFor(() => expect(page.data.shutter).toBe(1))
  cutoutStore.setFeather(2)
  cutoutStore.setColor('#D94646')
  expect(page.data.shutter).toBe(1)
})
