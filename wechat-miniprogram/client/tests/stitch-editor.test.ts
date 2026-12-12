import { stitchStore } from '../miniprogram/pages/stitch/store'
import { STITCH_LIMITS } from '../miniprogram/core/stitch-plan'

interface Editor {
  data: { selected: number; rows: { id: string; covers: object[] }[]; activeTool: string }
  setData: (patch: object) => void
  onLoad(): void
  onShow(): void
  onUnload(): void
  selectImage(event: object): void
  switchTool(event: object): void
  moveUp(event: object): void
  remove(event: object): void
  clearImages(): void
  addImages(): Promise<void>
  selectSegment(event: object): void
  applyWidth(): void
  toggleMask(): void
  startMask(event: object): void
  endMask(event: object): void
  undoMask(): void
}

const images = Array.from({ length: STITCH_LIMITS.maxImages }, (_, index) => ({
  path: `${index}.jpg`, width: 640, height: 320, orientation: 'up' as const,
}))
const tap = (dataset: object) => ({ currentTarget: { dataset } })
const chooseMedia = vi.fn(({ fail }: WechatMiniprogram.ChooseMediaOption) => {
  fail?.({ errMsg: 'chooseMedia:fail cancel' })
})
let page: Editor

beforeAll(async () => {
  vi.stubGlobal('wx', { chooseMedia, getFileSystemManager: () => ({ unlink: vi.fn() }) })
  vi.stubGlobal('Page', (definition: Editor) => { page = definition })
  await import('../miniprogram/pages/stitch/index')
  page.setData = (patch) => { Object.assign(page.data, patch) }
  page.onLoad()
  page.onShow()
})

afterAll(() => {
  page.onUnload()
  vi.unstubAllGlobals()
})

test('the filmstrip follows a moved photo, falls back to its neighbor on removal and resets on clear', () => {
  stitchStore.add(images.slice(0, 3))
  const [first, second] = page.data.rows
  page.selectImage(tap({ id: second.id }))
  expect(page.data.selected).toBe(1)
  page.moveUp(tap({ id: second.id }))
  expect(page.data.selected).toBe(0)
  expect(page.data.rows[page.data.selected].id).toBe(second.id)
  page.remove(tap({ id: second.id }))
  expect(page.data.rows[page.data.selected].id).toBe(first.id)

  page.switchTool(tap({ tool: 'layout' }))
  stitchStore.setGap(21)
  page.switchTool(tap({ tool: 'export' }))
  expect(page.data.activeTool).toBe('export')
  expect(stitchStore.state.gap).toBe(21)
  page.clearImages()
  expect(page.data).toMatchObject({ selected: -1, activeTool: 'order', rows: [] })
})

test('adding to a nearly full strip only offers its remaining places', async () => {
  stitchStore.clear()
  stitchStore.add(images.slice(0, -2))
  await page.addImages()
  expect(chooseMedia).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ count: 2, sourceType: ['album'] }))
  expect(page.data.rows).toHaveLength(STITCH_LIMITS.maxImages - 2)
})

test('oversize preview stays editable and switches explicitly between segment and full-width recovery', () => {
  page.clearImages()
  stitchStore.setGap(0)
  stitchStore.add(images.slice(0, 10).map(item => ({ ...item, width: 1080, height: 2400 })))
  expect(page.data).toMatchObject({ outputHeight: 24000, canGenerate: false, suggestedWidth: 675 })
  page.selectSegment(tap({ index: 1 }))
  expect(page.data).toMatchObject({ segment: 1, selected: 5, outputHeight: 24000, segmentHeight: 12000 })
  page.applyWidth()
  expect(page.data).toMatchObject({ width: 675, segment: null, outputHeight: 15000, suggestedWidth: null })
})

test('a fast drag may finish before layout is measured, clips to its own slice, and updates the thumbnail', () => {
  page.clearImages()
  stitchStore.add(images.slice(0, 2))
  let measure!: (rect: object) => void
  const query = {
    in: () => query,
    select: () => query,
    boundingClientRect: (cb: typeof measure) => { measure = cb; return query },
    exec: vi.fn(),
  }
  Object.assign(wx, { createSelectorQuery: () => query })
  page.switchTool(tap({ tool: 'edit' }))
  page.toggleMask()
  const id = page.data.rows[0].id
  const down = { clientX: 260, clientY: 100, identifier: 1 }
  const up = { clientX: 20, clientY: -50, identifier: 1 }
  page.startMask({ ...tap({ id }), touches: [down] })
  page.endMask({ changedTouches: [up] })
  measure({ left: 100, top: 20, width: 320, height: 160 })
  expect(stitchStore.state.items[0].masks).toEqual([{ x: 0, y: 0, width: 320, height: 160 }])
  expect(page.data.rows[0].covers).toEqual([{ index: 0, left: 0, top: 0, width: 50, height: 50 }])
  page.undoMask()
  expect(page.data.rows[0].covers).toEqual([])
  page.switchTool(tap({ tool: 'order' }))
  expect(page.data).toMatchObject({ masking: false })
})
