import { ExportStore, type ExportSource } from '../miniprogram/pages/export/store'
import { registerWorkCanvas, unregisterWorkCanvas } from '../miniprogram/services/canvas'

const photo: ExportSource = {
  photoPath: 'work.jpg', maskPath: null, color: '#438EDB', feather: 0, width: 852, height: 480,
}

let canvas: WechatMiniprogram.Canvas

afterEach(() => {
  unregisterWorkCanvas(canvas)
  vi.unstubAllGlobals()
})

function setup(source = photo, sizeAt = (_quality: number) => 12_000) {
  const draws: { path: string; mode: string; rectangle: number[] }[] = []
  const ctx = {
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    drawImage: vi.fn((image: WechatMiniprogram.Image, ...rectangle: number[]) => {
      draws.push({ path: image.src, mode: ctx.globalCompositeOperation, rectangle })
    }),
    fillRect: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
      width, height, data: new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]),
    })),
    putImageData: vi.fn(),
  }
  canvas = {
    width: 1,
    height: 1,
    getContext: () => ctx,
    createImage: () => ({ width: source.width, height: source.height, set src(path: string) {
      Object.defineProperty(this, 'src', { value: path })
      ;(this as unknown as WechatMiniprogram.Image).onload()
    } }),
  } as unknown as WechatMiniprogram.Canvas
  registerWorkCanvas(canvas)

  const generated = new Map<string, { width: number; height: number; type: 'png' | 'jpeg'; size: number }>()
  const encode = vi.fn((options: WechatMiniprogram.CanvasToTempFilePathOption) => {
    const type = options.fileType === 'jpg' ? 'jpeg' : 'png'
    const tempFilePath = `${generated.size}.${type}`
    generated.set(tempFilePath, {
      width: options.canvas!.width, height: options.canvas!.height, type, size: sizeAt(options.quality ?? 0.98),
    })
    options.success?.({ tempFilePath, errMsg: 'canvasToTempFilePath:ok' })
  })
  const getImageInfo = vi.fn(({ src, success }: WechatMiniprogram.GetImageInfoOption) => {
    const file = generated.get(src)!
    success?.({ ...file, orientation: 'up', path: src, errMsg: 'getImageInfo:ok' })
  })
  const saveToAlbum = vi.fn(({ success }: WechatMiniprogram.SaveImageToPhotosAlbumOption) => {
    success?.({ errMsg: 'saveImageToPhotosAlbum:ok' })
  })
  const unlink = vi.fn()
  vi.stubGlobal('wx', {
    canvasToTempFilePath: encode,
    getImageInfo,
    saveImageToPhotosAlbum: saveToAlbum,
    getFileSystemManager: () => ({
      getFileInfo: ({ filePath, success }: WechatMiniprogram.GetFileInfoOption) => {
        success?.({ size: generated.get(filePath)!.size, digest: '', errMsg: 'getFileInfo:ok' })
      },
      unlink,
    }),
  })
  return { store: new ExportStore(source), encode, getImageInfo, saveToAlbum, unlink, ctx, draws }
}

test('locked ratio follows width', () => {
  const { store } = setup()
  store.setPreset('original')
  store.setWidth(426)
  expect(store.state).toMatchObject({ preset: 'custom', width: 426, height: 240 })
  store.setHeight(120)
  expect(store.state.width).toBe(213)
})

test('any change invalidates result', async () => {
  const { store, unlink } = setup()
  await store.generate(false)
  const path = store.state.result!.path
  store.setLimit(50)
  expect(store.state.result).toBeNull()
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: path }))
})

test('unreachable KB blocks save', async () => {
  const { store, encode, saveToAlbum } = setup(photo, () => 30_000)
  store.setFormat('jpg')
  store.setLimit(20)
  await store.generate(false)

  const reason = 'JPG 在最低画质下仍超过 20.0 KB，请减少像素后重试。'
  expect(store.state.result).toMatchObject({ ok: false, size: 30_000, quality: 0.10, reason })
  expect(encode.mock.calls.map(([options]) => options.quality)).toEqual([0.98, 0.10])
  await expect(store.save()).rejects.toThrow(reason)
  expect(saveToAlbum).not.toHaveBeenCalled()
})

test('transparent export forces png and keeps size', async () => {
  const { store, encode, ctx, saveToAlbum } = setup(photo, () => 30_000)
  store.setFormat('jpg')
  store.setPreset('413x579')
  store.setLimit(20)
  await store.generate(true)

  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    fileType: 'png', destWidth: 413, destHeight: 579, quality: undefined,
  }), undefined)
  expect(ctx.fillRect).not.toHaveBeenCalled()
  const reason = 'PNG 无损格式超过 20.0 KB，可改选 JPG 或减少像素。'
  expect(store.state.result).toMatchObject({ format: 'png', width: 413, height: 579, ok: false, reason })
  await expect(store.save()).rejects.toThrow(reason)
  expect(saveToAlbum).not.toHaveBeenCalled()
  expect(store.state.format).toBe('jpg')
})

test('composition note matches desktop copy', () => {
  const { store } = setup()
  expect(store.compositionNote).toBe('照片比例匹配，按指定像素输出。')
  store.setPreset('295x413')
  expect(store.compositionNote).toBe('完整保留照片，多余区域填底色；透明 PNG 则保留透明。')
  store.setFit('cover')
  expect(store.compositionNote).toBe('已裁剪填满。调整左右／上下位置，检查头顶和肩部是否完整。')
})

test('295 × 413 JPG at 20 KB searches the expected qualities at the same dimensions', async () => {
  const { store, encode, getImageInfo, saveToAlbum, unlink } = setup(photo, (quality) => Math.round(quality * 40_000))
  store.setPreset('295x413')
  store.setFormat('jpg')
  store.setLimit(20)
  await store.generate(false)

  const qualities = [0.98, 0.10, 0.54, 0.32, 0.43, 0.485, 0.5125, 0.49875, 0.505625, 0.5021875, 0.50046875, 0.499609375]
  expect(encode.mock.calls.map(([options]) => options)).toEqual(qualities.map((quality) => expect.objectContaining({
    canvas, width: 295, height: 413, destWidth: 295, destHeight: 413, fileType: 'jpg', quality: expect.closeTo(quality, 10),
  })))
  const path = '11.jpeg'
  expect(getImageInfo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ src: path }))
  expect(store.state.result).toEqual({ path, width: 295, height: 413, format: 'jpg', ok: true, size: 19_984,
    quality: expect.closeTo(0.499609375, 10) })
  expect(unlink.mock.calls.map(([options]) => options.filePath)).toEqual(qualities.slice(1).map((_, i) => `${i}.jpeg`))
  await expect(store.save()).resolves.toBe('saved')
  expect(saveToAlbum).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: path }))
  expect(encode).toHaveBeenCalledTimes(12)
})

test('uses the same crop for the photo and softened mask, then fills the background', async () => {
  const { store, ctx, draws, unlink } = setup({ ...photo, maskPath: 'gray.png', feather: 1, width: 2, height: 1 })
  store.setPreset('295x413')
  store.setFit('cover')
  store.setCrop(1, 0.5)
  await store.generate(false)

  const cropWidth = 295 / 413
  const crop = [2 - cropWidth, 0, cropWidth, 1, 0, 0, 295, 413]
  expect(draws).toEqual([
    { path: 'gray.png', mode: 'source-over', rectangle: [0, 0, 2, 1] },
    { path: 'work.jpg', mode: 'source-over', rectangle: crop },
    { path: '0.png', mode: 'destination-in', rectangle: crop },
  ])
  const mask = ctx.putImageData.mock.calls[0][0]
  expect([...mask.data]).toEqual([255, 255, 255, 85, 255, 255, 255, 170])
  expect(ctx.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 295, 413)
  expect(ctx.fillStyle).toBe('#438EDB')
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '0.png' }))
})

test('resizing from a tall mask to a wide output stays within the canvas pixel limit', async () => {
  const { store } = setup({ ...photo, maskPath: 'gray.png', width: 1, height: 2048 })
  let width = canvas.width
  Object.defineProperty(canvas, 'width', {
    get: () => width,
    set(value: number) {
      expect(value * canvas.height).toBeLessThanOrEqual(16_000_000)
      width = value
    },
  })
  store.setLockRatio(false)
  store.setWidth(16384)
  store.setHeight(1)

  await store.generate(false)

  expect(store.state.result).toMatchObject({ width: 16384, height: 1, ok: true })
})

test('does not publish a result when the encoder returns different pixel dimensions', async () => {
  const { store, getImageInfo, unlink } = setup()
  getImageInfo.mockImplementation(({ success }) => {
    success?.({ width: 1, height: 1, type: 'png', orientation: 'up', path: '0.png', errMsg: 'getImageInfo:ok' })
  })

  await expect(store.generate(false)).rejects.toThrow('生成文件的格式或尺寸与设置不符，请重新生成。')
  expect(store.state).toMatchObject({ result: null, generating: false })
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '0.png' }))
})

test('discards an encoding that finishes after an export setting changes', async () => {
  const { store, encode, getImageInfo, unlink } = setup()
  const finish = encode.getMockImplementation()!
  let complete!: () => void
  encode.mockImplementationOnce((options) => { complete = () => finish(options) })

  const generation = store.generate(false)
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1))
  store.setFit('cover')
  complete()
  await generation

  expect(store.state).toMatchObject({ result: null, generating: false })
  expect(getImageInfo).not.toHaveBeenCalled()
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '0.png' }))
})

test('invalid dimensions and size limits never reach the encoder', async () => {
  const { store, encode } = setup()
  store.setWidth(16385)
  await expect(store.generate(false)).rejects.toThrow('宽高须为 1–16384 的整数，总像素不超过 1600 万。')
  store.setPreset('original')
  store.setLimit(0)
  await expect(store.generate(true)).rejects.toThrow('文件大小上限须为 1–100000 的整数 KB。')
  expect(encode).not.toHaveBeenCalled()
})
