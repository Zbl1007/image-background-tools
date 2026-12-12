import { ResizeStore } from '../miniprogram/pages/resize/store'
import { encodeCanvas, loadImage, withWorkCanvas } from '../miniprogram/services/canvas'
import { chooseImages, readImageInfo } from '../miniprogram/services/media'
import { saveToAlbum } from '../miniprogram/services/album'
import { releaseTempFile } from '../miniprogram/services/temp-files'

vi.mock('../miniprogram/services/temp-files', () => ({ releaseTempFile: vi.fn() }))
vi.mock('../miniprogram/services/album', () => ({ saveToAlbum: vi.fn() }))
vi.mock('../miniprogram/services/media', () => ({ chooseImages: vi.fn(), readImageInfo: vi.fn(), previewImage: vi.fn() }))
vi.mock('../miniprogram/services/canvas', () => ({ encodeCanvas: vi.fn(), loadImage: vi.fn(), withWorkCanvas: vi.fn() }))

const source = { path: 'camera', width: 4032, height: 3024, orientation: 'right' } as const
const ctx = { fillRect: vi.fn(), drawImage: vi.fn(), transform: vi.fn(), scale: vi.fn(), fillStyle: '' }
let store: ResizeStore
function readback(width: number, height: number, type = 'jpeg') {
  vi.mocked(readImageInfo).mockResolvedValue({ width, height, type } as Awaited<ReturnType<typeof readImageInfo>>)
}

beforeEach(() => {
  vi.resetAllMocks()
  store = new ResizeStore()
  store.select(source)
  vi.mocked(withWorkCanvas).mockImplementation(async (_w, _h, fn) => fn({ getContext: () => ctx } as unknown as WechatMiniprogram.Canvas))
  vi.mocked(encodeCanvas).mockResolvedValue({ path: 'result', size: 16000 })
  readback(3024, 4032)
})

test('uses the full original, EXIF transform, proportional shortcuts and current ratio after relocking', async () => {
  expect(store.state).toMatchObject({ width: 3024, height: 4032, limitKB: 200 })
  await store.generate()
  expect(loadImage).toHaveBeenCalledWith(expect.anything(), 'camera')
  expect(withWorkCanvas).toHaveBeenCalledWith(3024, 4032, expect.anything())
  expect(ctx.transform).toHaveBeenCalledWith(0, 1, -1, 0, 3024, 0)
  expect(ctx.fillStyle).toBe('#FFFFFF')
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 3024, 4032)
  store.scale(50)
  store.scale(50)
  expect(store.state).toMatchObject({ width: 1512, height: 2016, result: null })
  expect(releaseTempFile).toHaveBeenCalledWith('result')
  store.resize('width', 600)
  expect(store.state.height).toBe(800)
  store.lock(false)
  store.resize('height', 300)
  store.lock(true)
  store.resize('height', 200)
  expect(store.state.width).toBe(400)
  store.scale(75)
  expect(store.state).toMatchObject({ width: 2268, height: 3024 })
})

test('rejects invalid dimensions or limits before allocating a canvas', async () => {
  for (const width of [0,-1,1.5,16385,5000]) {
    store.resize('width', width)
    await expect(store.generate()).rejects.toThrow()
  }
  store.scale(100)
  store.configure({ minKB: 210 })
  await expect(store.generate()).rejects.toThrow()
  expect(withWorkCanvas).not.toHaveBeenCalled()
})

test('PNG stays transparent and offers explicit JPG retry for overflow, keeping dimensions and limits', async () => {
  store.configure({ format: 'png', limitKB: 10 })
  readback(3024,4032,'png')
  await store.generate()
  expect(ctx.fillRect).not.toHaveBeenCalled()
  expect(encodeCanvas).toHaveBeenCalledTimes(1)
  expect(store.state.result).toMatchObject({ ok: false, canRetryJpg: true })
  await store.save()
  expect(saveToAlbum).not.toHaveBeenCalled()
  store.configure({ format: 'jpg' })
  readback(3024,4032)
  let i = 0
  vi.mocked(encodeCanvas).mockImplementation(async (_c,_f,q) => ({ path: `jpg${++i}`, size: Math.round(q! * 20000) }))
  await store.generate()
  expect(store.state.result).toMatchObject({ ok: true, width: 3024, height: 4032, format: 'jpg' })
  expect(store.state.result!.size).toBeLessThanOrEqual(10000)
  expect(releaseTempFile).toHaveBeenCalledTimes(12)
  expect(releaseTempFile).not.toHaveBeenCalledWith(store.state.result!.path)
})

test('checks lower bound and rejects incorrect format or size on readback', async () => {
  store.configure({ minKB: 20 })
  await store.generate()
  expect(store.state.result).toMatchObject({ok: false, canRetryJpg: false})
  for (const type of ['png', 'jpeg']) {
    readback(type === 'png' ? 3024 : 3025,4032,type)
    await expect(store.generate()).rejects.toThrow()
    expect(store.state.result).toBeNull()
  }
})

test('keeps an earlier in-range JPEG when a higher quality drops below the minimum', async () => {
  store.configure({ minKB: 10, limitKB: 20 })
  vi.mocked(encodeCanvas).mockImplementation(async (_canvas, _format, quality) => ({
    path: `jpg-${quality}`,
    size: quality! > 0.55 ? 20001 : quality === 0.54 ? 12000 : 9999,
  }))
  await store.generate()
  expect(encodeCanvas).toHaveBeenCalledTimes(12)
  expect(store.state.result).toMatchObject({ ok: true, quality: 0.54, size: 12000, path: 'jpg-0.54' })
  expect(releaseTempFile).toHaveBeenCalledTimes(11)
  expect(releaseTempFile).not.toHaveBeenCalledWith('jpg-0.54')
  store.lock(false)
  expect(store.state.result).toBeNull()
  expect(releaseTempFile).toHaveBeenCalledWith('jpg-0.54')
})

test('changing settings during encoding discards stale output and guards against duplicate submissions', async () => {
  let finish!: (value: {path:string; size:number}) => void
  vi.mocked(encodeCanvas).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const run = store.generate()
  await store.generate()
  await vi.waitFor(() => expect(encodeCanvas).toHaveBeenCalledTimes(1))
  store.scale(50)
  finish({path: 'stale', size: 12000})
  await run
  expect(store.state.result).toBeNull()
  expect(releaseTempFile).toHaveBeenCalledWith('stale')
})

test('retains denied and cancelled saves, defers cleanup until the active save finishes', async () => {
  await store.generate()
  vi.mocked(saveToAlbum).mockResolvedValueOnce('denied').mockResolvedValueOnce('cancelled')
  await store.save()
  await store.save()
  expect(store.state.result?.path).toBe('result')
  let finish!: (r: 'saved') => void
  vi.mocked(saveToAlbum).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const saving = store.save()
  store.dispose()
  expect(releaseTempFile).toHaveBeenCalledWith('camera')
  expect(releaseTempFile).not.toHaveBeenCalledWith('result')
  finish('saved')
  await saving
  expect(releaseTempFile).toHaveBeenCalledWith('result')
})

test('the page keeps a cancelled selection, blocks invalid KB and lets the user retry a transient failure', async () => {
  interface ResizePage {
    data: ResizeStore['state'] & { validationError: string; error: string; sourceSize: string; saved: boolean }
    onLoad(): void
    onCanvasReady(): void
    onUnload(): void
    choose(): Promise<void>
    edit(event: { currentTarget: { dataset: {field: string} }; detail: { value: string } }): void
    generate(): Promise<void>
    save(): Promise<void>
  }
  const register = vi.fn<(page: ResizePage) => void>()
  vi.stubGlobal('Page', register)
  vi.stubGlobal('wx', { getFileSystemManager: () => ({
    getFileInfo({ success }: {success: (info: {size: number}) => void}) { success({ size: 1250000 }) },
  }) })
  await import('../miniprogram/pages/resize/index')
  const page = {
    ...register.mock.calls[0][0],
    setData(patch: object) { Object.assign(this.data, patch) },
  }
  page.onLoad()
  page.onCanvasReady()
  try {
    vi.mocked(chooseImages).mockResolvedValueOnce([source]).mockResolvedValueOnce([])
    await page.choose()
    await page.choose()
    expect(chooseImages).toHaveBeenCalledWith(1, ['album'])
    expect(page.data).toMatchObject({ path: 'camera', sourceSize: '1250.0 KB', width: 3024, height: 4032 })
    expect(releaseTempFile).not.toHaveBeenCalled()
    const setMin = (value: string) => page.edit({ currentTarget: {dataset: {field: 'minKB'}}, detail: {value} })
    setMin('201')
    await page.generate()
    expect(page.data.validationError).toContain('不能超过上限')
    expect(page.data.error).toBe('')
    expect(withWorkCanvas).not.toHaveBeenCalled()
    setMin('')
    vi.mocked(encodeCanvas).mockRejectedValueOnce(new Error('请重试。'))
    await page.generate()
    expect(page.data).toMatchObject({ validationError: '', error: '请重试。', generating: false })
    await page.generate()
    expect(page.data).toMatchObject({ error: '', result: { ok: true, path: 'result' } })
    vi.mocked(saveToAlbum).mockResolvedValueOnce('saved')
    await page.save()
    expect(page.data).toMatchObject({ saved: true, result: null })
    expect(releaseTempFile).toHaveBeenCalledWith('result')
  } finally {
    page.onUnload()
    vi.unstubAllGlobals()
  }
  expect(releaseTempFile).toHaveBeenCalledWith('camera')
})
