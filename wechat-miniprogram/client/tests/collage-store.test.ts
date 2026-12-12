import { layout, placement, TEMPLATES } from '../miniprogram/core/collage-layout'
import { CollageStore } from '../miniprogram/pages/collage/store'
import { registerWorkCanvas, unregisterWorkCanvas } from '../miniprogram/services/canvas'
import type { ChosenImage } from '../miniprogram/services/media'

function photo(id: number, width = 800, height = 600, orientation: ChosenImage['orientation'] = 'up'): ChosenImage {
  return { path: `photo-${id}.jpg`, width, height, orientation }
}

type Matrix = [number, number, number, number, number, number]
type Point = [number, number]
type PathCommand = ['rect' | 'moveTo' | 'lineTo' | 'closePath', ...number[]]

let canvas: WechatMiniprogram.Canvas | undefined

afterEach(() => {
  if (canvas) unregisterWorkCanvas(canvas)
  canvas = undefined
  vi.unstubAllGlobals()
})

function setup() {
  let matrix: Matrix = [1, 0, 0, 1, 0, 0]
  let pathMatrix = matrix
  let path: PathCommand[] = []
  let clip: PathCommand[] = []
  let clipMatrix = matrix
  const saved: { matrix: Matrix; clip: PathCommand[]; clipMatrix: Matrix }[] = []
  const draws: { source: string; clip: PathCommand[]; clipMatrix: Matrix; corners: Point[] }[] = []
  const transform = (a: number, b: number, c: number, d: number, x: number, y: number) => {
    const [ma, mb, mc, md, mx, my] = matrix
    matrix = [ma * a + mc * b, mb * a + md * b, ma * c + mc * d, mb * c + md * d,
      ma * x + mc * y + mx, mb * x + md * y + my]
  }
  const ctx = {
    fillStyle: '',
    fillRect: vi.fn(),
    fillText: vi.fn((text: string) => text),
    measureText: () => ({ width: 120 }),
    save: () => { saved.push({ matrix, clip, clipMatrix }) },
    restore: () => { ({ matrix, clip, clipMatrix } = saved.pop()!) },
    setTransform: (...values: Matrix) => { matrix = values },
    transform,
    translate: (x: number, y: number) => transform(1, 0, 0, 1, x, y),
    scale: (x: number, y: number) => transform(x, 0, 0, y, 0, 0),
    rotate: (radians: number) => transform(Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians), 0, 0),
    beginPath: () => { path = []; pathMatrix = matrix },
    rect: (x: number, y: number, w: number, h: number) => path.push(['rect', x, y, w, h]),
    moveTo: (x: number, y: number) => path.push(['moveTo', x, y]),
    lineTo: (x: number, y: number) => path.push(['lineTo', x, y]),
    closePath: () => path.push(['closePath']),
    clip: () => { clip = path.slice(); clipMatrix = pathMatrix },
    drawImage: (image: WechatMiniprogram.Image, x: number, y: number, w: number, h: number) => {
      const [a, b, c, d, dx, dy] = matrix
      const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
      draws.push({ source: image.src, clip, clipMatrix, corners: corners.map(([px, py]) => [a * px + c * py + dx, b * px + d * py + dy]) })
    },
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
  const save = vi.fn(({ success }: WechatMiniprogram.SaveImageToPhotosAlbumOption) => {
    success?.({ errMsg: 'saveImageToPhotosAlbum:ok' })
  })
  const unlink = vi.fn()
  vi.stubGlobal('wx', {
    canvasToTempFilePath: encode,
    getImageInfo: ({ src, success }: WechatMiniprogram.GetImageInfoOption) => {
      success?.({ ...files.get(src)!, path: src, orientation: 'up', errMsg: 'getImageInfo:ok' })
    },
    saveImageToPhotosAlbum: save,
    getFileSystemManager: () => ({
      getFileInfo: ({ success }: WechatMiniprogram.GetFileInfoOption) => {
        success?.({ size: 48_000, digest: '', errMsg: 'getFileInfo:ok' })
      },
      unlink,
    }),
  })
  return { store: new CollageStore(), ctx, draws, encode, save, unlink }
}

test('switches templates without losing spare photos or their framing', () => {
  const store = new CollageStore()
  expect(store.state).toMatchObject({ templateId: 'auto', margin: 4, gap: 1.5, paper: '#F8F4EC', longEdge: 2160 })
  store.add([photo(1), photo(2), photo(3), photo(4)])
  const ids = store.state.photos.map(({ id }) => id)
  store.select(3)
  store.setAngle(35)

  store.setTemplate('duo')
  expect(store.state.photos.map(({ id }) => id)).toEqual(ids)
  expect(store.state.slots.map((slot) => slot?.photoId)).toEqual(ids.slice(0, 2))
  expect(store.state.spares.map(({ photoId }) => photoId)).toEqual(ids.slice(2))

  store.setTemplate('grid4')
  expect(store.state.slots.map((slot) => slot?.photoId)).toEqual(ids)
  expect(store.state.slots[3]?.angle).toBe(35)
  expect(store.state.spares).toHaveLength(0)
})

test('swaps occupied slots, fills empty slots and sends a displaced photo to the tray', () => {
  const { store, unlink } = setup()
  store.setTemplate('cover')
  store.add([photo(1), photo(2), photo(3), photo(4)])
  const [a, b, c, spare] = store.state.photos.map(({ id }) => id)
  store.swap(0, 2)
  expect(store.state.slots.map((slot) => slot?.photoId)).toEqual([c, b, a])
  expect(store.state.selected).toBe(2)

  store.fillSlot(1, spare)
  expect(store.state.slots.map((slot) => slot?.photoId)).toEqual([c, spare, a])
  expect(store.state.spares.map(({ photoId }) => photoId)).toEqual([b])
  store.setTemplate('grid4')
  store.removePhoto(c)
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: photo(3).path }))
  store.fillSlot(0, b)
  expect(store.state.slots.map((slot) => slot?.photoId ?? null)).toEqual([b, spare, a, null])
})

test('clamps a large nudge at 0.49 of the photo in rotated coordinates', () => {
  const store = new CollageStore()
  store.add([photo(1, 1000, 600, 'right')])
  store.setZoom(1.75)
  store.setAngle(30)
  store.nudge(100, -100)

  const slot = store.state.slots[0]!
  const [cell] = store.plan().cells
  const view = placement(slot, cell)
  const dx = slot.offsetX * cell.w
  const dy = slot.offsetY * cell.h
  const cos = Math.cos(Math.PI / 6)
  const sin = Math.sin(Math.PI / 6)
  expect([slot.w, slot.h]).toEqual([600, 1000])
  expect(cos * dx + sin * dy).toBeCloseTo(view.width * 0.49)
  expect(-sin * dx + cos * dy).toBeCloseTo(-view.height * 0.49)
  expect(dx).toBeCloseTo(view.dx)
  expect(dy).toBeCloseTo(view.dy)
  store.resetFrame()
  expect(store.state.slots[0]).toMatchObject({ offsetX: 0, offsetY: 0, zoom: 1, angle: 0 })
})

test('quarter turns keep the angle in the slider range', () => {
  const store = new CollageStore()
  store.add([photo(1)])
  store.setAngle(170)
  store.rotate90(1)
  expect(store.state.slots[0]?.angle).toBe(-100)
  store.rotate90(-1)
  expect(store.state.slots[0]?.angle).toBe(170)
  for (let i = 0; i < 12; i++) {
    store.rotate90(-1)
    expect(store.state.slots[0]!.angle).toBeGreaterThanOrEqual(-180)
    expect(store.state.slots[0]!.angle).toBeLessThanOrEqual(180)
  }
})

test('reports the exact number of empty cells before acquiring the export canvas', async () => {
  const store = new CollageStore()
  store.setTemplate('grid4')
  store.add([photo(1)], 2)
  expect(store.state.slots.map((slot) => slot?.photoId ?? null)).toEqual([null, null, store.state.photos[0].id, null])
  await expect(store.generate()).rejects.toThrow(/^还需要 3 张照片才能保存。$/)
  expect(store.state.result).toBeNull()
})

test.each(['grid4', 'cover', 'x-split'])('%s exports the actual 2160-pixel layout, clips and photo placement', async (templateId) => {
  const { store, draws, encode } = setup()
  const template = TEMPLATES.find(({ id }) => id === templateId)!
  const junction = { x: 0.31, y: 0.66 }
  const expected = layout(template, 4, { longEdge: 2160, ratio: 'template', margin: 4, gap: 1.5, caption: true, junction })
  const sources = [photo(1, 1200, 600, 'right'), photo(2, 750, 930, 'up'), photo(3, 960, 520, 'down-mirrored'), photo(4, 730, 510, 'left-mirrored')]
  const uprightSizes = [[600, 1200], [750, 930], [960, 520], [510, 730]]
  const cornerOrders = [[1, 2, 3, 0], [0, 1, 2, 3], [3, 2, 1, 0], [0, 3, 2, 1]]
  store.setTemplate(templateId)
  store.setCaption('我们的周末')
  if (template.cross) store.setJunction(junction.x, junction.y)
  store.add(sources)
  for (let index = 0; index < expected.cells.length; index++) {
    store.select(index)
    store.setAngle([0, 33, -90, 127][index])
    store.setZoom([1, 1.5, 2, 2.6][index])
    store.nudge(0.12 - 0.02 * index, -0.16 + 0.03 * index)
  }

  await store.generate()

  expect(draws).toHaveLength(expected.cells.length)
  for (const [index, cell] of expected.cells.entries()) {
    const draw = draws[index]
    const [w, h] = uprightSizes[index]
    const view = placement({ ...store.state.slots[index]!, w, h }, cell)
    const { width, height, radians, dx, dy } = view
    const cx = cell.x + cell.w / 2 + dx
    const cy = cell.y + cell.h / 2 + dy
    const uprightCorners = [[-width / 2, -height / 2], [width / 2, -height / 2],
      [width / 2, height / 2], [-width / 2, height / 2]]
    const corners = cornerOrders[index].map((corner) => {
      const [x, y] = uprightCorners[corner]
      return [cx + Math.cos(radians) * x - Math.sin(radians) * y, cy + Math.sin(radians) * x + Math.cos(radians) * y]
    })
    expect(draw.clip).toEqual(cell.points
      ? [['moveTo', ...cell.points[0]], ...cell.points.slice(1).map((point) => ['lineTo', ...point]), ['closePath']]
      : [['rect', cell.x, cell.y, cell.w, cell.h]])
    expect(draw.clipMatrix).toEqual([1, 0, 0, 1, 0, 0])
    expect(draw.source).toBe(sources[index].path)
    expect(draw.corners).toEqual(corners.map((corner) => corner.map((coord) => expect.closeTo(coord, 6))))
  }
  const { width, height } = expected
  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canvas, width, height, destWidth: width, destHeight: height, fileType: 'jpg' }), undefined)
  expect(store.state.result).toMatchObject({ path: 'result-0.jpeg', format: 'jpg', width, height, size: 48_000, ok: true })
  expect([canvas!.width, canvas!.height]).toEqual([1, 1])
})

test('clamps the X junction and centers it again', () => {
  const store = new CollageStore()
  store.setTemplate('x-split')
  store.setJunction(-1, 2)
  expect(store.state.junction).toEqual({ x: 0.15, y: 0.85 })
  store.centerJunction()
  expect(store.state.junction).toEqual({ x: 0.5, y: 0.5 })
})

test.each([
  ['warm', '#F8F4EC', '#222720'], ['white', '#ffffff', '#222720'], ['film', '#252725', '#ffffff'],
] as const)('uses the desktop %s paper and caption colors', async (look, paper, ink) => {
  const { store, ctx } = setup()
  const fillColors: string[] = []
  ctx.fillRect.mockImplementation(() => { fillColors.push(ctx.fillStyle) })
  store.add([photo(1)])
  store.setLook(look)
  store.setCaption('底色')

  await store.generate()

  expect(fillColors[0]).toBe(paper)
  expect(ctx.fillStyle).toBe(ink)
  expect(ctx.fillText).toHaveBeenCalledOnce()
  expect(fillColors.slice(1)).toEqual(look === 'film' ? Array(20).fill('#e5e2d9') : [])
})

test('saves the exact checked file and discards it when the export settings change', async () => {
  const { store, encode, save, unlink } = setup()
  store.add([photo(1)])
  store.setTemplate('instant')
  store.setLongEdge(1080)
  store.setFormat('png')

  await store.generate()
  expect(store.state.result).toMatchObject({ path: 'result-0.png', format: 'png', width: 864, height: 1080 })
  await expect(store.save()).resolves.toBe('saved')
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'result-0.png' }))
  expect(encode).toHaveBeenCalledOnce()

  store.setCaption('底色')
  expect(store.state.result).toBeNull()
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'result-0.png' }))
})

test('releases an encoded file if the settings change during export', async () => {
  const { store, encode, unlink } = setup()
  const finishEncoding = encode.getMockImplementation()!
  let complete!: () => void
  encode.mockImplementationOnce((options) => { complete = () => finishEncoding(options) })
  store.add([photo(1)])
  const pending = store.generate()
  await vi.waitFor(() => expect(encode).toHaveBeenCalledOnce())

  store.setCaption('新题字')
  complete()
  await pending

  expect(store.state.result).toBeNull()
  expect(store.state.generating).toBe(false)
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'result-0.jpeg' }))
})
