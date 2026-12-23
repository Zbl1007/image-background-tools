import { planStitch } from '../miniprogram/core/stitch-plan'
import { StitchStore } from '../miniprogram/pages/stitch/store'
import { registerWorkCanvas, unregisterWorkCanvas } from '../miniprogram/services/canvas'
import type { ChosenImage } from '../miniprogram/services/media'

function photo(id: number, width = 600, height = 400, orientation: ChosenImage['orientation'] = 'up'): ChosenImage {
  return { path: `photo-${id}.jpg`, width, height, orientation }
}

let canvas: WechatMiniprogram.Canvas

afterEach(() => {
  unregisterWorkCanvas(canvas)
  vi.unstubAllGlobals()
})

function setup(size = 12_000) {
  let matrix = [1, 0, 0, 1, 0, 0]
  const draws: { path: string; corners: number[][] }[] = []
  const ctx = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    getImageData: vi.fn(),
    fillStyle: '',
    fillRect: vi.fn(),
    setTransform: vi.fn((...values: number[]) => { matrix = values }),
    drawImage: vi.fn((image: WechatMiniprogram.Image, x: number, y: number, width: number, height: number) => {
      const [a, b, c, d, e, f] = matrix
      const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
      draws.push({ path: image.src, corners: corners.map(([px, py]) => [a * px + c * py + e, b * px + d * py + f]) })
    }),
  }
  canvas = {
    width: 1,
    height: 1,
    getContext: () => ctx,
    createImage: () => ({ set src(path: string) {
      Object.defineProperty(this, 'src', { value: path })
      ;(this as unknown as WechatMiniprogram.Image).onload()
    } }),
  } as unknown as WechatMiniprogram.Canvas
  registerWorkCanvas(canvas)

  const files = new Map<string, { width: number; height: number; type: 'jpeg' | 'png' }>()
  const encode = vi.fn((options: WechatMiniprogram.CanvasToTempFilePathOption) => {
    const type = options.fileType === 'jpg' ? 'jpeg' : 'png'
    const tempFilePath = `result-${files.size}.${type}`
    files.set(tempFilePath, { width: options.canvas!.width, height: options.canvas!.height, type })
    options.success?.({ tempFilePath, errMsg: 'canvasToTempFilePath:ok' })
  })
  const saveToAlbum = vi.fn(({ success }: WechatMiniprogram.SaveImageToPhotosAlbumOption) => {
    success?.({ errMsg: 'saveImageToPhotosAlbum:ok' })
  })
  const unlink = vi.fn()
  vi.stubGlobal('wx', {
    canvasToTempFilePath: encode,
    getImageInfo: ({ src, success }: WechatMiniprogram.GetImageInfoOption) => {
      success?.({ ...files.get(src)!, orientation: 'up', path: src, errMsg: 'getImageInfo:ok' })
    },
    saveImageToPhotosAlbum: saveToAlbum,
    getFileSystemManager: () => ({
      getFileInfo: ({ success }: WechatMiniprogram.GetFileInfoOption) => {
        success?.({ size, digest: '', errMsg: 'getFileInfo:ok' })
      },
      unlink,
    }),
  })
  return { store: new StitchStore(), encode, ctx, draws, saveToAlbum, unlink }
}

test('first addition uses the widest upright image and later additions keep the width', () => {
  const { store } = setup()
  store.add([photo(1, 950, 250, 'right'), photo(2, 500, 720, 'left')])
  expect(store.state.width).toBe(720)
  store.setWidth(680)
  store.add([photo(3, 2000, 1000)])
  expect(store.state.width).toBe(680)
})

test('a new list caps its default width at 1440', () => {
  const { store } = setup()
  store.add([photo(1, 1000, 1800, 'right-mirrored')])
  expect(store.state.width).toBe(1440)
  store.clear()
  store.add([photo(2, 710, 850)])
  expect(store.state.width).toBe(710)
})

test('caps the list at 30 and reports how many from the last batch were added', () => {
  const { store, unlink } = setup()
  store.add(Array.from({ length: 29 }, (_, index) => photo(index + 1)))
  store.add([photo(30), photo(31), photo(32)])

  expect(store.state.items.map(({ path }) => path)).toEqual(Array.from({ length: 30 }, (_, index) => photo(index + 1).path))
  expect(store.state.notice).toBe('最多 30 张，已添加前 1 张。')
  expect(unlink.mock.calls.map(([options]) => options.filePath)).toEqual([photo(31).path, photo(32).path])
})

test('moves images by ID and keeps the order when an item reaches either end', () => {
  const { store } = setup()
  store.add([photo(1), photo(2), photo(3)])
  const [first, second, third] = store.state.items.map(({ id }) => id)
  store.moveUp(second)
  store.moveUp(second)
  expect(store.state.items.map(({ id }) => id)).toEqual([second, first, third])
  store.moveDown(first)
  store.moveDown(first)
  expect(store.state.items.map(({ id }) => id)).toEqual([second, third, first])
})

test('keeps a shared input path until its last row is removed', () => {
  const { store, unlink } = setup()
  store.add([photo(1), photo(1)])
  const [first, second] = store.state.items.map(({ id }) => id)
  expect(first).not.toBe(second)
  store.remove(first)
  expect(unlink).not.toHaveBeenCalled()
  store.remove(second)
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: photo(1).path }))
})

const mutations: [string, (store: StitchStore) => void][] = [
  ['add', (store) => store.add([photo(3)])],
  ['moveUp', (store) => store.moveUp(store.state.items[1].id)],
  ['moveDown', (store) => store.moveDown(store.state.items[0].id)],
  ['remove', (store) => store.remove(store.state.items[0].id)],
  ['clear', (store) => store.clear()],
  ['setWidth', (store) => store.setWidth(500)],
  ['setGap', (store) => store.setGap(20)],
  ['setColor', (store) => store.setColor('#438EDB')],
  ['setFormat', (store) => store.setFormat('jpg')],
  ['setTransparent', (store) => store.setTransparent(true)],
  ['setLimit', (store) => store.setLimit(50)],
]

test.each(mutations)('%s invalidates the checked file', async (_name, mutate) => {
  const { store, unlink } = setup()
  store.add([photo(1), photo(2)])
  await store.generate()
  expect(store.state.result).toMatchObject({ path: 'result-0.png', ok: true })

  mutate(store)

  expect(store.state.result).toBeNull()
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'result-0.png' }))
})

test('fails the size preflight before drawing an oversized long image', async () => {
  const { store, ctx, encode } = setup()
  store.add(Array.from({ length: 20 }, (_, index) => photo(index, 100, 1000)))
  store.setWidth(1440)

  await expect(store.generate()).rejects.toThrow('长图超过可导出尺寸（高度 15000 px、总计 1600 万像素）。请减小输出宽度或间距，或移除部分图片。')
  expect(store.state.result).toBeNull()
  expect(ctx.drawImage).not.toHaveBeenCalled()
  expect(encode).not.toHaveBeenCalled()
})

test('keeps PNG transparent and fills the chosen background when exporting JPG', async () => {
  const { store, ctx, encode } = setup()
  store.add([photo(1), photo(2)])
  store.setGap(16)
  store.setColor('#438EDB')
  store.setTransparent(true)
  await store.generate()

  expect(ctx.fillRect).not.toHaveBeenCalled()
  expect(encode.mock.calls[0][0].fileType).toBe('png')
  store.setFormat('jpg')
  await store.generate()
  expect(ctx.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 600, 816)
  expect(ctx.fillStyle).toBe('#438EDB')
  expect(encode.mock.calls[1][0].fileType).toBe('jpg')
})

test('places ten mixed-orientation images at the planned offsets with their corners upright', async () => {
  const { store, encode, draws } = setup()
  const sources = [
    photo(1, 300, 180, 'up'), photo(2, 220, 260, 'up-mirrored'), photo(3, 450, 250, 'down'),
    photo(4, 640, 400, 'down-mirrored'), photo(5, 490, 680, 'left-mirrored'), photo(6, 1100, 700, 'right'),
    photo(7, 730, 440, 'right-mirrored'), photo(8, 850, 500, 'left'), photo(9, 580, 810, 'up'), photo(10, 990, 720, 'right'),
  ]
  const uprightSizes = [
    [300, 180], [220, 260], [450, 250], [640, 400], [680, 490], [700, 1100], [440, 730], [500, 850], [580, 810], [720, 990],
  ].map(([width, height]) => ({ width, height }))
  const cornerOrders = [
    [0, 1, 2, 3], [1, 0, 3, 2], [2, 3, 0, 1], [3, 2, 1, 0], [0, 3, 2, 1], [1, 2, 3, 0],
    [2, 1, 0, 3], [3, 0, 1, 2], [0, 1, 2, 3], [1, 2, 3, 0],
  ]
  const gap = 17
  const { width, height, heights } = planStitch(uprightSizes, 720, gap)
  store.add(sources)
  store.setWidth(width)
  store.setGap(gap)
  store.setFormat('jpg')

  await store.generate()

  let top = 0
  expect(draws).toHaveLength(10)
  for (const [index, drawn] of draws.entries()) {
    const bottom = top + heights[index]
    const rectangle = [[0, top], [width, top], [width, bottom], [0, bottom]]
    expect(drawn.path).toBe(sources[index].path)
    expect(drawn.corners).toEqual(cornerOrders[index].map((corner) => rectangle[corner].map((coord) => expect.closeTo(coord, 6))))
    top = bottom + gap
  }
  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    canvas, width, height, destWidth: width, destHeight: height, fileType: 'jpg', quality: 0.98,
  }), undefined)
  expect(store.state.result).toMatchObject({ width, height, format: 'jpg', size: 12_000, ok: true })
  expect([canvas.width, canvas.height]).toEqual([1, 1])
})

test('reports an unmet KB limit and saves the exact checked file after a successful retry', async () => {
  const { store, saveToAlbum, encode } = setup(30_000)
  store.add([photo(1)])
  store.setFormat('jpg')
  store.setLimit(20)
  await store.generate()

  const reason = 'JPG 在最低画质下仍超过 20.0 KB，请减少像素后重试。'
  expect(encode.mock.calls.map(([options]) => options.quality)).toEqual([0.98, 0.10])
  expect(store.state.result).toMatchObject({ ok: false, reason })
  await expect(store.save()).rejects.toThrow(reason)
  expect(saveToAlbum).not.toHaveBeenCalled()

  store.setLimit(50)
  await store.generate()
  expect(store.state.result).toMatchObject({ path: 'result-2.jpeg', ok: true })
  await expect(store.save()).resolves.toBe('saved')
  expect(saveToAlbum).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'result-2.jpeg' }))
  expect(encode).toHaveBeenCalledTimes(3)
})

test('discards an encoding that returns after the image list changes', async () => {
  const { store, encode, unlink } = setup()
  const finishEncoding = encode.getMockImplementation()!
  let complete!: () => void
  encode.mockImplementationOnce((options) => { complete = () => finishEncoding(options) })
  store.add([photo(1), photo(2)])
  const generation = store.generate()
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1))

  store.remove(store.state.items[0].id)
  complete()
  await generation

  expect(store.state.result).toBeNull()
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'result-0.png' }))
})

test('crop, redaction and undo invalidate files, and reordering drops stale seams but keeps the masks', async () => {
  const { store } = setup()
  store.add([photo(1), photo(2), photo(3)])
  const [first, second] = store.state.items
  await store.generate()
  store.setCrop(first.id, 'bottom', 72)
  expect(store.state.result).toBeNull()
  store.setCrop(second.id, 'top', 90)
  expect(store.plan().height).toBe(1038)
  await store.generate()
  store.addMask(second.id, { x: 0.1, y: 0 }, { x: 0.4, y: 1 })
  expect(store.state.result).toBeNull()
  await store.generate()
  store.moveUp(second.id)
  expect(store.state.items[0]).toMatchObject({ id: second.id, top: 0, masks: [{ x: 60, y: 90, width: 180, height: 310 }] })
  expect(store.state.items[1].bottom).toBe(0)
  await store.generate()
  store.undoMask(second.id)
  expect(store.state.result).toBeNull()
  expect(store.state.items[0].masks).toEqual([])
  store.setCrop(second.id, 'bottom', 60)
  store.remove(first.id)
  expect(store.state.items[0].bottom).toBe(0)
})

test.each(['png', 'jpg'] as const)('clips after orientation and burns masks into the %s file at the correct strip offset', async (format) => {
  const { store, ctx, draws } = setup()
  store.add([photo(1, 100, 40), photo(2, 200, 100, 'right')])
  const id = store.state.items[1].id
  store.setTransparent(true)
  store.setFormat(format)
  store.setGap(5)
  store.setCrop(id, 'top', 20)
  store.setCrop(id, 'bottom', 30)
  store.addMask(id, { x: 0.25, y: 0.25 }, { x: 0.625, y: 0.75 })
  await store.generate()
  expect(store.state.result).toMatchObject({ width: 100, height: 195 })
  expect(ctx.rect).toHaveBeenCalledWith(0, 45, 100, 150)
  expect(ctx.clip).toHaveBeenCalledTimes(1)
  expect(draws[1].corners).toEqual([[100, 25], [100, 225], [0, 225], [0, 25]])
  expect(ctx.fillRect).toHaveBeenLastCalledWith(25, 82, 38, 76)
  expect(ctx.fillStyle).toBe('#25282D')
  expect(ctx.setTransform).toHaveBeenLastCalledWith(1, 0, 0, 1, 0, 0)
})

test('exports each whole segment on demand with the same file settings and releases the previous result', async () => {
  const { store, draws, unlink } = setup()
  store.add(Array.from({ length: 10 }, (_, i) => photo(i, 1080, 2400)))
  store.setLimit(20)
  store.setFormat('jpg')
  expect(store.layout().suggestedWidth).toBe(675)
  expect(store.state.width).toBe(1080)
  store.selectSegment(0)
  expect(store.plan()).toEqual({ width: 1080, height: 12000, heights: Array(5).fill(2400) })
  await store.generate()
  expect(store.state.result).toMatchObject({ width: 1080, height: 12000, ok: true, format: 'jpg' })
  expect(draws.map(({ path }) => path)).toEqual(store.state.items.slice(0, 5).map(({ path }) => path))
  store.selectSegment(1)
  expect(store.state.result).toBeNull()
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'result-0.jpeg' }))
  await store.generate()
  expect(draws.map(({ path }) => path)).toEqual(store.state.items.map(({ path }) => path))
  expect(store.state.limitKB).toBe(20)
  store.setGap(5)
  expect(store.state.segment).toBeNull()
  expect(store.state.result).toBeNull()
})

test('a stale screenshot analysis cannot change the new list and unreadable pixels keep manual editing available', async () => {
  const { store, ctx } = setup()
  store.add([photo(1), photo(2)])
  const id = store.state.items[1].id
  const pending = store.detect()
  store.remove(id)
  await pending
  expect(store.state).toMatchObject({ scanning: false, items: [{ top: 0, bottom: 0 }] })
  store.add([photo(3)])
  ctx.getImageData.mockImplementation(() => { throw new Error('pixel read failed') })
  await store.detect()
  expect(store.state.notice).toContain('1 处需手调')
  store.setCrop(store.state.items[0].id, 'bottom', 40)
  expect(store.plan().height).toBe(760)
  store.clearCrops()
  expect(store.plan().height).toBe(800)
})

test('keeps the second segment and its masks after an encoding error or a denied album request', async () => {
  const { store, ctx, encode, saveToAlbum } = setup()
  store.add(Array.from({ length: 10 }, (_, i) => photo(i, 1080, 2400)))
  const target = store.state.items[6]
  store.addMask(target.id, { x: 0.25, y: 0.5 }, { x: 0.75, y: 1 })
  store.selectSegment(1)
  encode.mockImplementationOnce(({ fail }) => fail?.({ errMsg: 'encode failed' }))
  await expect(store.generate()).rejects.toThrow('无法生成图片')
  expect(store.state).toMatchObject({ segment: 1, result: null })
  await store.generate()
  expect(ctx.fillRect).toHaveBeenLastCalledWith(270, 3600, 540, 1200)
  saveToAlbum.mockImplementationOnce(({ fail }) => fail?.({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }))
  Object.assign(wx, { showModal: ({ fail }: WechatMiniprogram.ShowModalOption) => fail?.({ errMsg: 'cancel' }) })
  await expect(store.save()).resolves.toBe('denied')
  const result = store.state.result
  expect(store.state.segment).toBe(1)
  await expect(store.save()).resolves.toBe('saved')
  expect(saveToAlbum).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: result!.path }))
})
