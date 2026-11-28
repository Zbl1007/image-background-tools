import { orientedSize } from '../../core/orientation'
import { STITCH_LIMITS } from '../../core/stitch-plan'
import { chooseImages } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { drawThumbnail } from './draw'
import { stitchStore, type StitchState } from './store'

interface StitchPage {
  visible: boolean
  canvasReady: boolean
  lastLimitKB: number
  preparingThumbnails: boolean
  thumbnails: Map<string, string | null>
  unsubscribe?: () => void
}

interface Row {
  id: string
  width: number
  height: number
  src: string
  thumbnailFailed: boolean
  previewHeight: number
}

const formats = [
  { value: 'png', label: 'PNG' },
  { value: 'jpg', label: 'JPG' },
]
const PREVIEW_MAX_WIDTH = 500

Page({
  data: {
    ...stitchStore.state,
    formats,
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
    if (stitchStore.state.generating) stitchStore.clearResult()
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

    let plan: ReturnType<typeof stitchStore.plan> | undefined
    let validationError = ''
    if (state.items.length) {
      try {
        plan = stitchStore.plan()
        validationError = stitchStore.limitError ?? ''
      } catch (error) {
        validationError = error instanceof Error ? error.message : '请检查长图设置。'
      }
    }
    const scale = plan ? Math.min(1, PREVIEW_MAX_WIDTH / plan.width) : 0
    const rows = state.items.map((item, index) => {
      const { width, height } = orientedSize(item.width, item.height, item.orientation)
      const thumbnail = page.thumbnails.get(item.id)
      return {
        id: item.id, width, height, src: thumbnail ?? '', thumbnailFailed: thumbnail === null,
        previewHeight: plan ? plan.heights[index] * scale : 0,
      }
    })
    this.setData({
      ...state,
      rows,
      validationError,
      canGenerate: page.canvasReady && !!plan && !validationError && !state.generating,
      transparentOutput: state.format === 'png' && state.transparent,
      limitEnabled: state.limitKB !== null,
      outputHeight: plan?.height ?? 0,
      previewWidth: plan ? plan.width * scale : 0,
      previewGap: plan ? state.gap * scale : 0,
    })
    void this.prepareThumbnails()
  },

  async prepareThumbnails() {
    const page = this.stitchPage
    if (!page || page.preparingThumbnails) return
    page.preparingThumbnails = true
    try {
      while (page.visible && page.canvasReady && this.stitchPage === page && !stitchStore.state.generating) {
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
    if (!page || this.data.choosing || stitchStore.state.items.length >= STITCH_LIMITS.maxImages) return
    this.setData({ choosing: true, selectionError: '' })
    try {
      const files = await chooseImages(STITCH_LIMITS.maxImages, ['album'])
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
