import { layout, TEMPLATES } from '../miniprogram/core/collage-layout'
import { drawPreview } from '../miniprogram/pages/collage/draw'
import { collageStore, CollageStore } from '../miniprogram/pages/collage/store'

afterEach(() => vi.unstubAllGlobals())

test('the three-photo auto example uses the live paper layout and never becomes exportable', async () => {
  const store = new CollageStore()
  store.setMargin(8)
  store.setGap(2)
  const example = { width: 640, height: 960 } as WechatMiniprogram.Image
  const drawImage = vi.fn()
  const ctx = {
    setTransform: vi.fn(), fillRect: vi.fn(), drawImage, beginPath: vi.fn(), rect: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
  }
  const canvas = { getContext: () => ctx } as unknown as WechatMiniprogram.Canvas
  drawPreview(canvas, store.plan(), store.state, () => undefined, example)

  const auto = TEMPLATES.find(({ id }) => id === 'auto')!
  const sheet = layout(auto, 3, { ...store.state, caption: false })
  expect(drawImage.mock.calls.map((args) => args.slice(-4))).toEqual(sheet.cells.map(({ x, y, w, h }) => [x, y, w, h]))
  expect(store.state.photos).toHaveLength(0)
  await expect(store.generate()).rejects.toThrow('还需要 1 张照片才能保存。')
})

test('a tap on a photo opens framing, but photo swaps keep the material tray in place', async () => {
  interface Editor {
    data: { activeTool: string; hasFrame: boolean; angle: number }
    setData: (patch: object) => void
    onLoad(): void
    onShow(): void
    onUnload(): void
    switchTool(event: object): void
    finishPreviewTouch(gesture: object): void
    usePhoto(event: object): void
    removePhoto(): void
  }
  const register = vi.fn<(page: Editor) => void>()
  vi.stubGlobal('Page', register)
  vi.stubGlobal('wx', { getFileSystemManager: () => ({ unlink: vi.fn() }) })
  await import('../miniprogram/pages/collage/index')
  const page = register.mock.calls[0][0]
  page.setData = (patch) => { Object.assign(page.data, patch) }
  collageStore.add(['a', 'b'].map((path) => ({ path, width: 500, height: 500, orientation: 'up' })))
  collageStore.setAngle(23)
  page.onLoad()
  page.onShow()
  try {
    const tap = { target: { kind: 'photo', index: 0 }, moved: false }
    expect(page.data.activeTool).toBe('template')
    page.finishPreviewTouch({ ...tap, moved: true })
    expect(page.data.activeTool).toBe('template')
    page.finishPreviewTouch(tap)
    expect(page.data).toMatchObject({ activeTool: 'frame', hasFrame: true, angle: 23 })
    page.switchTool({ currentTarget: { dataset: { tool: 'photos' } } })
    page.finishPreviewTouch(tap)
    expect(page.data.activeTool).toBe('photos')
    const secondId = collageStore.state.photos[1].id
    page.usePhoto({ currentTarget: { dataset: { id: secondId } } })
    expect(collageStore.state.slots[0]?.photoId).toBe(secondId)
    expect(collageStore.state.slots[1]?.angle).toBe(23)
    page.removePhoto()
    page.removePhoto()
    expect(page.data).toMatchObject({ activeTool: 'template', hasFrame: false })
  } finally {
    page.onUnload()
  }
})
