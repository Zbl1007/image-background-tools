import { ExportStore, type ExportSource } from '../miniprogram/pages/export/store'
import { registerWorkCanvas, unregisterWorkCanvas } from '../miniprogram/services/canvas'
import { planPrint } from '../miniprogram/core/print-layout'
import { decodeSpec, parseRequirements } from '../miniprogram/core/photo-spec'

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
    fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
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
    showModal: ({ success }: WechatMiniprogram.ShowModalOption) => {
      success?.({ confirm: false, cancel: true, content: '', errMsg: 'ok' })
    },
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
  const { store, encode, ctx, saveToAlbum } = setup({ ...photo, maskPath: 'mask.png' }, () => 30_000)
  store.setFormat('jpg')
  store.setPreset('413x579')
  store.setLimit(20)
  await store.generate(true)

  expect(encode).toHaveBeenCalledTimes(2)
  expect(encode).toHaveBeenNthCalledWith(1, expect.objectContaining({
    fileType: 'png', destWidth: photo.width, destHeight: photo.height, quality: undefined,
  }), undefined)
  expect(encode).toHaveBeenNthCalledWith(2, expect.objectContaining({
    fileType: 'png', destWidth: 413, destHeight: 579, quality: undefined,
  }), undefined)
  expect(store.canRetryJpg).toBe(false)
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
  expect(store.state.fit).toBe('cover')
  store.setFit('contain')
  expect(store.compositionNote).toBe('完整保留照片，多余区域填底色；透明 PNG 则保留透明。')
  store.setFit('cover')
  expect(store.compositionNote).toBe('已裁剪填满。调整左右／上下位置，检查头顶和肩部是否完整。')
})

test('transparent export requires an actual mask', async () => {
  const { store, encode } = setup()
  await expect(store.generate(true)).rejects.toThrow('先抠人像')
  expect(encode).not.toHaveBeenCalled()
  expect(store.state.result).toBeNull()
})

test('switching an oversized opaque PNG to JPG keeps the composition and rechecks bytes', async () => {
  const { store, encode, unlink } = setup(photo, (q) => Math.round(q * 40000))
  store.setPreset('295x413')
  expect(store.state.format).toBe('jpg')
  store.setFormat('png')
  store.setCrop(0.9, 0.3)
  store.setMin(10)
  store.setLimit(20)
  await store.generate(false)
  expect(store.canRetryJpg).toBe(true)
  expect(store.state.result).toMatchObject({ format: 'png', ok: false, size: 39200 })
  await store.retryJpg()
  expect(store.canRetryJpg).toBe(false)
  expect(store.state).toMatchObject({ format: 'jpg', minKB: 10, limitKB: 20, fit: 'cover', cropX: 0.9, cropY: 0.3,
    result: { ok: true, size: 19984, width: 295, height: 413, format: 'jpg' } })
  expect(encode).toHaveBeenCalledTimes(13)
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: '0.png' }))
})

test('enforces the full inclusive KB interval for both formats and a discontinuous JPEG encoder', async () => {
  const { store, encode, saveToAlbum } = setup(photo, q => q > 0.55 ? 20001 : 9999)
  store.setMin(10)
  store.setLimit(20)
  store.setFormat('jpg')
  await store.generate(false)
  expect(encode).toHaveBeenCalledTimes(12)
  expect(store.state.result).toMatchObject({ size: 9999, ok: false, reason: expect.stringContaining('下限') })
  await expect(store.save()).rejects.toThrow('下限')
  store.setMin(30)
  await expect(store.generate(false)).rejects.toThrow('下限不能超过上限')
  store.setLimit(null)
  store.setFormat('png')
  await store.generate(false)
  expect(store.canRetryJpg).toBe(false)
  await expect(store.save()).rejects.toThrow('下限')
  expect(saveToAlbum).not.toHaveBeenCalled()
})

test('keeps an earlier fitting encoding if a later higher quality JPEG falls below the minimum', async () => {
  const { store, encode, unlink } = setup(photo, q => q > 0.55 ? 20001 : q === 0.54 ? 12000 : 9999)
  store.setFormat('jpg')
  store.setMin(10)
  store.setLimit(20)
  await store.generate(false)
  expect(encode).toHaveBeenCalledTimes(12)
  expect(store.state.result).toMatchObject({ size: 12000, quality: 0.54, ok: true, path: '2.jpeg' })
  expect(unlink.mock.calls.map(([args]) => args.filePath)).not.toContain('2.jpeg')
})

test('a partial specification updates paired dimensions directly and retains the other edits', async () => {
  const { store, ctx } = setup({ ...photo, maskPath: 'mask.png' })
  store.setMin(12)
  store.setCrop(1, 0)
  store.applySpec(parseRequirements('红底，295 × 413，JPG，20KB以内').values)
  expect(store.state).toMatchObject({ width: 295, height: 413, format: 'jpg', minKB: 12, limitKB: 20, color: '#D94646' })
  await store.generate(false)
  expect(ctx.fillStyle).toBe('#D94646')
  store.setWidth(590)
  expect(store.state.height).toBe(826)
  expect(decodeSpec(store.specCode)).toEqual({ width: 590, height: 826, color: '#D94646', minKB: 12, limitKB: 20,
    fit: store.state.fit, format: 'jpg' })
})

test('batch checks all six unique outputs on the original mask and releases each immediately', async () => {
  const { store, encode, getImageInfo, saveToAlbum, unlink, draws } = setup({ ...photo, maskPath: 'mask.png' })
  store.setPreset('295x413')
  store.setCrop(0.75, 0.5)
  store.setFormat('jpg')
  store.setBatch([{ width: 295, height: 413 }, { width: 413, height: 579 }, { width: 295, height: 413 }],
    ['#FFFFFF', '#438EDB', '#D94646', '#438edb'])
  expect(store.state.batch).toHaveLength(6)
  await Promise.all([store.saveBatch(), store.saveBatch()])
  expect(store.state.batch.map(item => item.status)).toEqual(Array(6).fill('已保存'))
  expect(encode.mock.calls.filter(([args]) => args.fileType === 'jpg').map(([args]) => [args.width, args.height]))
    .toEqual([[295,413], [295,413], [295,413], [413,579], [413,579], [413,579]])
  expect(draws.filter(({ path }) => path === 'mask.png')).toHaveLength(6)
  expect(getImageInfo).toHaveBeenCalledTimes(6)
  expect(saveToAlbum).toHaveBeenCalledTimes(6)
  expect(unlink).toHaveBeenCalledTimes(12)
  store.setCrop(0, 0)
  expect(store.state.batch).toHaveLength(0)
})

test('unmasked batches keep one original per size after applying a different requested background', async () => {
  const { store, saveToAlbum, ctx } = setup({ ...photo, color: '#FFFFFF' })
  store.applySpec({ width: 295, height: 413, color: '#438EDB' })
  store.setBatch([{ width: 295, height: 413 }, { width: 413, height: 579 }], ['#438EDB'])
  expect(store.state.batch.map(item => item.label)).toEqual(['295 × 413 · 原照', '413 × 579 · 原照'])
  await store.saveBatch()
  expect(saveToAlbum).toHaveBeenCalledTimes(2)
  expect(ctx.fillStyle).toBe('#FFFFFF')
  expect(store.state.color).toBe('#438EDB')
})

test.each(['stop', 'change'])('a late permission grant cannot write an obsolete batch after %s', async action => {
  const { store, saveToAlbum, unlink } = setup()
  store.setBatch([{ width: 295, height: 413 }, { width: 413, height: 579 }], [photo.color])
  saveToAlbum.mockImplementationOnce(({ fail }) => fail?.({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }))
  const openSetting = vi.fn<(options: WechatMiniprogram.OpenSettingOption) => void>()
  Object.assign(wx, {
    showModal: ({ success }: WechatMiniprogram.ShowModalOption) => {
      success?.({ confirm: true, cancel: false, content: '', errMsg: 'ok' })
    },
    openSetting,
  })
  const batch = store.saveBatch()
  await vi.waitFor(() => expect(openSetting).toHaveBeenCalledTimes(1))
  if (action === 'stop') store.stopBatch()
  else store.setLimit(30)
  openSetting.mock.calls[0][0].success?.({
    authSetting: { 'scope.writePhotosAlbum': true }, subscriptionsSetting: { mainSwitch: false }, errMsg: 'openSetting:ok',
  })
  await batch
  expect(saveToAlbum).toHaveBeenCalledTimes(1)
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '0.png' }))
  expect(store.state.batch.map(item => item.status)).toEqual(action === 'stop' ? ['等待', '等待'] : [])
})

test('denied permission stops immediately, then retry only saves unfinished versions', async () => {
  const { store, saveToAlbum, unlink } = setup({ ...photo, maskPath: 'mask.png' })
  store.setBatch([{ width: 295, height: 413 }], ['#FFFFFF', '#438EDB', '#D94646'])
  saveToAlbum.mockImplementationOnce(saveToAlbum.getMockImplementation()!).mockImplementationOnce(({ fail }) => {
    fail?.({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
  })
  await store.saveBatch()
  expect(store.state.batch.map(item => item.status)).toEqual(['已保存', '失败', '等待'])
  expect(store.state.batch[1].error).toContain('相册')
  expect(saveToAlbum).toHaveBeenCalledTimes(2)
  expect(unlink).toHaveBeenCalledTimes(4)
  store.setFormat(store.state.format)
  expect(store.state.batch.map(item => item.status)).toEqual(['已保存', '失败', '等待'])
  await store.saveBatch()
  expect(store.state.batch.map(item => item.status)).toEqual(['已保存', '已保存', '已保存'])
  expect(saveToAlbum).toHaveBeenCalledTimes(4)
  expect(unlink).toHaveBeenCalledTimes(8)
})

test('an out-of-range version never reaches the album, other versions can still be saved', async () => {
  let count = 0
  const { store, saveToAlbum } = setup(photo, () => ++count === 1 ? 20001 : 20000)
  store.setLimit(20)
  store.setBatch([{ width: 295, height: 413 }, { width: 413, height: 579 }], [photo.color])
  await store.saveBatch()
  expect(store.state.batch.map(item => item.status)).toEqual(['失败', '已保存'])
  expect(store.state.batch[0].error).toContain('超过')
  expect(saveToAlbum).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '1.png' }))
})

test('batch cancellation and changed settings discard late encodings and never save them', async () => {
  const { store, encode, saveToAlbum, unlink } = setup()
  store.setBatch([{ width: 295, height: 413 }], [photo.color])
  const finish = encode.getMockImplementation()!
  let complete!: () => void
  for (const action of ['stop', 'change']) {
    encode.mockImplementationOnce(options => { complete = () => finish(options) })
    const batch = store.saveBatch()
    await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(action === 'stop' ? 1 : 2))
    if (action === 'stop') store.stopBatch()
    else store.setLimit(30)
    complete()
    await batch
    expect(store.state.batch.map(item => item.status)).toEqual(action === 'stop' ? ['等待'] : [])
  }
  expect(unlink).toHaveBeenCalledTimes(2)
  expect(saveToAlbum).not.toHaveBeenCalled()
})

test('print uses an uncompressed tile and shared full-sheet layout, independent of online KB bounds', async () => {
  const { store, draws, ctx, encode, unlink, getImageInfo, saveToAlbum } = setup()
  store.setPreset('295x413')
  store.setLimit(5)
  const paper = planPrint(295, 413)
  await store.generatePrint()
  expect(encode.mock.calls.map(([options]) => [options.width, options.height, options.fileType, options.quality]))
    .toEqual([[295, 413, 'png', undefined], [1800, 1200, 'jpg', 0.98]])
  expect(draws.slice(1)).toEqual(paper.tiles.map(tile => ({ path: '0.png', mode: 'source-over',
    rectangle: [tile.x, tile.y, tile.width, tile.height] })))
  expect(ctx.moveTo.mock.calls).toEqual(paper.lines.map(line => line.slice(0, 2)))
  expect(ctx.lineTo.mock.calls).toEqual(paper.lines.map(line => line.slice(2)))
  expect(ctx.fillStyle).toBe('#FFFFFF')
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '0.png' }))
  expect(getImageInfo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ src: '1.jpeg' }))
  expect(store.state.result).toMatchObject({ width: 1800, height: 1200, format: 'jpg', ok: true, size: 12000 })
  expect(saveToAlbum).not.toHaveBeenCalled()
  await store.save()
  expect(saveToAlbum).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: '1.jpeg' }))
  store.setWidth(2000)
  await expect(store.generatePrint()).rejects.toThrow('放不下')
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
