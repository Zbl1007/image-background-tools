import { maskRect, previewPiece, type Point, type PreviewPiece, type Segment } from '../../core/stitch-edit'
import { STITCH_LIMITS } from '../../core/stitch-plan'
import { selectPageNode } from '../../services/canvas'
import { chooseImages } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { drawThumbnail, uprightPiece } from './draw'
import { stitchStore, type StitchState } from './store'

interface StitchPage {
  visible: boolean
  canvasReady: boolean
  lastLimitKB: number
  preparingThumbnails: boolean
  thumbnails: Map<string, string | null>
  drag?: Drag
  unsubscribe?: () => void
}

interface Drag {
  id: string
  start: WechatMiniprogram.TouchDetail
  end: WechatMiniprogram.TouchDetail
  done: boolean
  relative?: (touch: WechatMiniprogram.TouchDetail) => Point
}

interface Row extends PreviewPiece {
  id: string
  width: number
  height: number
  src: string
  thumbnailFailed: boolean
  previewHeight: number
  thumbWidth: number
  thumbHeight: number
}

const formats = [
  { value: 'png', label: 'PNG' },
  { value: 'jpg', label: 'JPG' },
]
const tools = [
  { value: 'order', label: '顺序' },
  { value: 'edit', label: '接缝与遮挡' },
  { value: 'layout', label: '尺寸底色' },
  { value: 'export', label: '导出' },
]
const PREVIEW_MAX_WIDTH = 570

Page({
  data: {
    ...stitchStore.state,
    formats,
    tools,
    activeTool: 'order',
    selected: -1,
    masking: false,
    draft: null as (Point & { id: string; width: number; height: number }) | null,
    segments: [] as Segment[],
    segmentHeight: 0,
    suggestedWidth: null as number | null,
    maxImages: STITCH_LIMITS.maxImages,
    rows: [] as Row[],
    choosing: false,
    saving: false,
    saved: false,
    canGenerate: false,
    transparentOutput: false,
    limitEnabled: false,
    previewWidth: 0,
    previewGap: 0,
    outputHeight: 0,
    validationError: '',
    selectionError: '',
    exportError: '',
    saveError: '',
  },
  stitchPage: undefined as StitchPage | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/stitch/index',
    }
  },

  onLoad() {
    const page: StitchPage = {
      visible: false, canvasReady: false, lastLimitKB: 2000, preparingThumbnails: false, thumbnails: new Map(),
    }
    this.stitchPage = page
    page.unsubscribe = stitchStore.subscribe((state) => {
      if (page.visible) this.setData({ exportError: '', saved: false })
      this.showState(state)
    })
  },

  onShow() {
    const page = this.stitchPage
    if (!page) return
    page.visible = true
    this.showState(stitchStore.state)
  },

  onHide() {
    const page = this.stitchPage
    if (!page) return
    page.visible = false
    page.canvasReady = false
    this.cancelMask()
    this.setData({ masking: false })
    if (stitchStore.state.generating || stitchStore.state.scanning) stitchStore.clearResult()
  },

  onUnload() {
    const page = this.stitchPage
    this.stitchPage = undefined
    if (!page) return
    page.unsubscribe?.()
    for (const path of page.thumbnails.values()) {
      if (path) releaseTempFile(path)
    }
    stitchStore.clear()
  },

  onCanvasReady() {
    const page = this.stitchPage
    if (!page) return
    page.canvasReady = true
    this.showState(stitchStore.state)
  },

  showState(state: StitchState) {
    const page = this.stitchPage
    if (!page?.visible) return

    const ids = new Set(state.items.map((item) => item.id))
    for (const [id, path] of page.thumbnails) {
      if (ids.has(id)) continue
      page.thumbnails.delete(id)
      if (path) releaseTempFile(path)
    }

    let plan: ReturnType<typeof stitchStore.layout> | undefined
    let validationError = ''
    if (state.items.length) {
      try {
        plan = stitchStore.layout()
        validationError = plan.overflow && state.segment === null
          ? '整图超过 15000 px 或 1600 万像素，请缩小宽度、调整间距或裁切图片。'
          : stitchStore.limitError ?? ''
      } catch (error) {
        validationError = error instanceof Error ? error.message : '请检查长图设置。'
      }
    }
    const scale = plan ? Math.min(1, PREVIEW_MAX_WIDTH / plan.width) : 0
    const rows = state.items.map((item, index) => {
      const source = uprightPiece(item)
      const { width, height } = source
      const outputWidth = plan?.width ?? width
      const rowHeight = plan?.heights[index] ?? height - item.top - item.bottom
      const thumbScale = 100 / Math.max(outputWidth, rowHeight)
      const thumbnail = page.thumbnails.get(item.id)
      return {
        id: item.id, width, height, src: thumbnail ?? '', thumbnailFailed: thumbnail === null,
        previewHeight: rowHeight * scale,
        thumbWidth: outputWidth * thumbScale, thumbHeight: rowHeight * thumbScale,
        ...previewPiece(source, item.masks, outputWidth, rowHeight),
      }
    })
    // Reordering changes the index. Removing the selection picks its closest neighbor.
    const selectedId = this.data.rows[this.data.selected]?.id
    const selected = rows.findIndex(({ id }) => id === selectedId)
    this.setData({
      ...state,
      rows,
      activeTool: rows.length ? this.data.activeTool : 'order',
      masking: !!plan && this.data.masking,
      selected: selected >= 0 ? selected : Math.min(Math.max(this.data.selected, 0), rows.length - 1),
      validationError,
      canGenerate: page.canvasReady && !!plan && !validationError && !state.generating && !state.scanning,
      transparentOutput: state.format === 'png' && state.transparent,
      limitEnabled: state.limitKB !== null,
      outputHeight: plan?.height ?? 0,
      suggestedWidth: plan?.suggestedWidth ?? null,
      segments: plan?.segments ?? [],
      segmentHeight: state.segment === null ? 0 : plan?.segments[state.segment]?.height ?? 0,
      previewWidth: plan ? plan.width * scale : 0,
      previewGap: plan ? state.gap * scale : 0,
    })
    void this.prepareThumbnails()
  },

  switchTool(event: WechatMiniprogram.BaseEvent) {
    const { tool } = event.currentTarget.dataset
    this.cancelMask()
    if (tools.some(({ value }) => value === tool)) this.setData({ activeTool: tool, masking: false })
  },

  selectImage(event: WechatMiniprogram.BaseEvent) {
    const id = String(event.currentTarget.dataset.id)
    const selected = this.data.rows.findIndex((item) => item.id === id)
    if (selected >= 0) this.setData({ activeTool: this.data.activeTool === 'edit' ? 'edit' : 'order', selected })
  },

  async detect() {
    if (!this.stitchPage?.canvasReady) return
    this.cancelMask()
    this.setData({ activeTool: 'edit', masking: false })
    await stitchStore.detect()
  },

  applyWidth() {
    if (this.data.suggestedWidth) stitchStore.setWidth(this.data.suggestedWidth)
  },

  selectSegment(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index)
    const range = this.data.segments[index]
    stitchStore.selectSegment(range ? index : null)
    if (range) this.setData({ selected: range.start })
  },

  changeCrop(event: WechatMiniprogram.Input) {
    const { edge, id } = event.currentTarget.dataset as { edge: string; id: string }
    if (edge !== 'top' && edge !== 'bottom') return
    const pixels = Number(event.detail.value)
    stitchStore.setCrop(String(id), edge, pixels)
    const item = stitchStore.state.items.find(row => row.id === String(id))
    if (item && item[edge] !== pixels) return String(item[edge])
  },

  clearCrops() {
    stitchStore.clearCrops()
  },

  toggleMask() {
    this.cancelMask()
    this.setData({ masking: !this.data.masking })
  },

  undoMask() {
    const row = this.data.rows[this.data.selected]
    if (row) stitchStore.undoMask(row.id)
  },

  startMask(event: WechatMiniprogram.TouchEvent) {
    this.cancelMask()
    const page = this.stitchPage
    if (!page?.visible || !this.data.masking || this.data.generating || event.touches.length !== 1) return
    const id = String(event.currentTarget.dataset.id)
    const index = this.data.rows.findIndex(row => row.id === id)
    if (index < 0) return
    const start = event.touches[0]
    const drag: Drag = { id, start, end: start, done: false }
    page.drag = drag
    selectPageNode(this, `#piece-${index}`).boundingClientRect(rect => {
      if (!page.visible || page.drag !== drag || this.stitchPage !== page) return
      if (!rect?.width || !rect.height) return this.cancelMask()
      drag.relative = touch => ({
        x: (touch.clientX - rect.left) / rect.width,
        y: (touch.clientY - rect.top) / rect.height,
      })
      this.showDrag(drag)
    }).exec()
  },

  moveMask(event: WechatMiniprogram.TouchEvent) {
    const drag = this.stitchPage?.drag
    if (!drag || event.touches.length !== 1 || event.touches[0].identifier !== drag.start.identifier) {
      return this.cancelMask()
    }
    drag.end = event.touches[0]
    this.showDrag(drag)
  },

  endMask(event: WechatMiniprogram.TouchEvent) {
    const drag = this.stitchPage?.drag
    if (!drag) return
    const end = event.changedTouches.find(touch => touch.identifier === drag.start.identifier)
    if (!end) return
    drag.end = end
    drag.done = true
    this.showDrag(drag)
  },

  showDrag(drag: Drag) {
    if (!drag.relative) return // touchend may beat the asynchronous bounding rectangle.
    const start = drag.relative(drag.start)
    const end = drag.relative(drag.end)
    if (drag.done) {
      this.cancelMask()
      const selected = this.data.rows.findIndex(row => row.id === drag.id)
      if (selected < 0) return
      this.setData({ selected })
      stitchStore.addMask(drag.id, start, end)
    } else {
      const rect = maskRect({ width: 100, height: 100 }, start, end)
      this.setData({ draft: rect ? { ...rect, id: drag.id } : null })
    }
  },

  cancelMask() {
    if (this.stitchPage) this.stitchPage.drag = undefined
    if (this.data.draft) this.setData({ draft: null })
  },

  async prepareThumbnails() {
    const page = this.stitchPage
    if (!page || page.preparingThumbnails) return
    page.preparingThumbnails = true
    try {
      while (page.visible && page.canvasReady && this.stitchPage === page && !stitchStore.state.generating && !stitchStore.state.scanning) {
        const item = stitchStore.state.items.find(({ id }) => !page.thumbnails.has(id))
        if (!item) return
        const isCurrent = () => this.stitchPage === page && page.visible && page.canvasReady
          && stitchStore.state.items.includes(item)
        try {
          const path = await drawThumbnail(item, isCurrent)
          if (!isCurrent()) {
            if (path) releaseTempFile(path)
            continue
          }
          if (path) page.thumbnails.set(item.id, path)
        } catch {
          if (!isCurrent()) continue
          page.thumbnails.set(item.id, null)
        }
        this.showState(stitchStore.state)
      }
    } finally {
      page.preparingThumbnails = false
    }
  },

  async addImages() {
    const page = this.stitchPage
    const remaining = STITCH_LIMITS.maxImages - stitchStore.state.items.length
    if (!page || this.data.choosing || remaining < 1) return
    this.setData({ choosing: true, selectionError: '' })
    try {
      const files = await chooseImages(remaining, ['album'])
      if (this.stitchPage === page) stitchStore.add(files)
      else for (const path of new Set(files.map((file) => file.path))) releaseTempFile(path)
    } catch (error) {
      if (this.stitchPage === page) {
        this.setData({ selectionError: error instanceof Error ? error.message : '无法选择图片，请重试。' })
      }
    } finally {
      if (this.stitchPage === page) this.setData({ choosing: false })
    }
  },

  moveUp(event: WechatMiniprogram.BaseEvent) {
    stitchStore.moveUp(String(event.currentTarget.dataset.id))
  },

  moveDown(event: WechatMiniprogram.BaseEvent) {
    stitchStore.moveDown(String(event.currentTarget.dataset.id))
  },

  remove(event: WechatMiniprogram.BaseEvent) {
    stitchStore.remove(String(event.currentTarget.dataset.id))
  },

  clearImages() {
    this.setData({ selectionError: '' })
    stitchStore.clear()
  },

  changeWidth(event: WechatMiniprogram.Input) {
    stitchStore.setWidth(Number(event.detail.value))
  },

  changeGap(event: WechatMiniprogram.Input) {
    stitchStore.setGap(Number(event.detail.value))
  },

  changeColor(event: WechatMiniprogram.CustomEvent<{ hex: string }>) {
    stitchStore.setColor(event.detail.hex)
  },

  changeFormat(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'png' || value === 'jpg') stitchStore.setFormat(value)
  },

  changeTransparent(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    stitchStore.setTransparent(event.detail.value)
  },

  toggleLimit(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    const page = this.stitchPage
    if (!page) return
    page.lastLimitKB = stitchStore.state.limitKB ?? page.lastLimitKB
    stitchStore.setLimit(event.detail.value ? page.lastLimitKB : null)
  },

  changeLimit(event: WechatMiniprogram.Input) {
    stitchStore.setLimit(Number(event.detail.value))
  },

  async generate() {
    const page = this.stitchPage
    if (!page?.visible || !this.data.canGenerate || this.data.choosing || this.data.saving) return
    this.setData({ saveError: '' })
    try {
      await stitchStore.generate()
    } catch (error) {
      if (this.stitchPage === page) {
        this.setData({ exportError: error instanceof Error ? error.message : '无法生成长图，请调整设置后重试。' })
      }
    }
  },

  backFromCheck() {
    if (!this.data.saving) stitchStore.clearResult()
  },

  async saveResult() {
    const page = this.stitchPage
    if (!page || this.data.saving || !stitchStore.state.result?.ok) return
    this.setData({ saving: true, saveError: '' })
    try {
      const outcome = await stitchStore.save()
      if (this.stitchPage !== page) return
      if (outcome === 'saved') {
        stitchStore.clearResult()
        this.setData({ saved: true })
      } else if (outcome === 'denied') {
        this.setData({ saveError: '请在设置中允许写入相册后重试。' })
      }
    } catch (error) {
      if (this.stitchPage === page) {
        this.setData({ saveError: error instanceof Error ? error.message : '无法保存图片，请重试。' })
      }
    } finally {
      if (this.stitchPage === page) this.setData({ saving: false })
    }
  },
})
