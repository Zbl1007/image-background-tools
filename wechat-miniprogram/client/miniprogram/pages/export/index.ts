import { SIZE_PRESETS } from '../../core/fit'
import { releaseTempFile } from '../../services/temp-files'
import { cutoutStore } from '../cutout/store'
import { exportStore, type ExportState } from './store'

interface Preview {
  key: string
  timer?: ReturnType<typeof setTimeout>
  path?: string
}

interface ExportPage {
  visible: boolean
  canvasReady: boolean
  lastLimitKB: number
  preview?: Preview
  unsubscribe?: () => void
}

const STAGE_RATIO = 8 / 5
const PREVIEW_PERCENT = 92
const KB_PRESETS = [20, 50, 100, 200]
const presets = [
  ...SIZE_PRESETS.map((preset) => ({
    id: preset.id,
    label: 'label' in preset ? preset.label : `${preset.w} × ${preset.h} px`,
  })),
  { id: 'custom', label: '自定义像素' },
]
const formats = [
  { value: 'jpg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
] as const
const fits = [
  { value: 'contain', label: '完整保留' },
  { value: 'cover', label: '裁剪填满' },
] as const

function releasePreview(page: ExportPage): void {
  const preview = page.preview
  page.preview = undefined
  if (preview?.timer !== undefined) clearTimeout(preview.timer)
  if (preview?.path) releaseTempFile(preview.path)
}

Page({
  data: {
    ...exportStore.state,
    presets,
    formats,
    fits,
    kbPresets: KB_PRESETS,
    presetIndex: 0,
    hasSource: false,
    canGenerate: false,
    showCrop: false,
    limitEnabled: false,
    compositionNote: '',
    sizeError: '',
    validationError: '',
    previewPath: '',
    previewError: '',
    previewWidth: 0,
    previewHeight: 0,
    actionError: '',
    saveError: '',
    saving: false,
    saved: false,
  },
  exportPage: undefined as ExportPage | undefined,

  onLoad() {
    const page: ExportPage = { visible: false, canvasReady: false, lastLimitKB: 200 }
    this.exportPage = page
    exportStore.setSource(cutoutStore.state.photo ? cutoutStore.exportSource() : null)
    page.unsubscribe = exportStore.subscribe((state) => this.showState(state))
  },

  onShow() {
    const page = this.exportPage
    if (!page) return
    page.visible = true
    this.showState(exportStore.state)
  },

  onHide() {
    const page = this.exportPage
    if (!page) return
    page.visible = false
    page.canvasReady = false
    if (!page.preview?.path) releasePreview(page)
    if (exportStore.state.generating) exportStore.clearResult()
  },

  onUnload() {
    const page = this.exportPage
    this.exportPage = undefined
    if (!page) return
    page.unsubscribe?.()
    releasePreview(page)
    exportStore.setSource(null)
  },

  onCanvasReady() {
    const page = this.exportPage
    if (!page) return
    page.canvasReady = true
    this.showState(exportStore.state)
  },

  showState(state: ExportState) {
    const page = this.exportPage
    if (!page?.visible) return
    const validationError = exportStore.validationError
    const sizeError = exportStore.sizeError
    this.setData({
      ...state,
      presetIndex: presets.findIndex(({ id }) => id === state.preset),
      hasSource: exportStore.hasSource,
      canGenerate: page.canvasReady && !validationError && !state.generating,
      showCrop: state.fit === 'cover' && exportStore.hasRatioMismatch,
      limitEnabled: state.limitKB !== null,
      compositionNote: exportStore.compositionNote,
      sizeError: sizeError ?? '',
      validationError: validationError ?? '',
      actionError: '',
      saved: false,
    })
    this.updatePreview(page, state)
  },

  updatePreview(page: ExportPage, { width, height, fit, cropX, cropY }: ExportState) {
    if (!exportStore.hasSource || exportStore.sizeError) {
      releasePreview(page)
      this.setData({ previewPath: '', previewError: '' })
      return
    }
    if (!page.canvasReady) return

    const key = JSON.stringify([width, height, fit, cropX, cropY])
    if (page.preview?.key === key) return
    releasePreview(page)
    const preview: Preview = { key }
    page.preview = preview

    const ratio = width / height
    this.setData({
      previewPath: '',
      previewError: '',
      previewWidth: PREVIEW_PERCENT * Math.min(1, ratio / STAGE_RATIO),
      previewHeight: PREVIEW_PERCENT * Math.min(1, STAGE_RATIO / ratio),
    })

    // Debounce dimension input so only the latest composition needs a draw.
    preview.timer = setTimeout(() => {
      preview.timer = undefined
      void this.renderPreview(page, preview)
    }, 120)
  },

  async renderPreview(page: ExportPage, preview: Preview) {
    const isCurrent = () => this.exportPage === page && page.visible && page.preview === preview
    if (!isCurrent()) return
    try {
      const path = await exportStore.preview(isCurrent)
      if (!path) return
      if (!isCurrent()) {
        releaseTempFile(path)
        return
      }
      preview.path = path
      this.setData({ previewPath: path })
    } catch (error) {
      if (isCurrent()) {
        this.setData({ previewError: error instanceof Error ? error.message : '无法生成构图预览，请重试。' })
      }
    }
  },

  changePreset(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const preset = presets[Number(event.detail.value)]
    if (preset) exportStore.setPreset(preset.id)
  },

  changeWidth(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    exportStore.setWidth(Number(event.detail.value))
  },

  changeHeight(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    exportStore.setHeight(Number(event.detail.value))
  },

  changeLock(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    exportStore.setLockRatio(event.detail.value)
  },

  changeFormat(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'jpg' || value === 'png') exportStore.setFormat(value)
  },

  changeFit(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'contain' || value === 'cover') exportStore.setFit(value)
  },

  changeCropX(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
    exportStore.setCrop(event.detail.value / 100, exportStore.state.cropY)
  },

  changeCropY(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
    exportStore.setCrop(exportStore.state.cropX, event.detail.value / 100)
  },

  toggleLimit(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    const page = this.exportPage
    if (!page) return
    page.lastLimitKB = exportStore.state.limitKB ?? page.lastLimitKB
    exportStore.setLimit(event.detail.value ? page.lastLimitKB : null)
  },

  changeLimit(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    exportStore.setLimit(Number(event.detail.value))
  },

  chooseLimit(event: WechatMiniprogram.BaseEvent) {
    const limit = Number(event.currentTarget.dataset.kb)
    if (KB_PRESETS.includes(limit)) exportStore.setLimit(limit)
  },

  generatePhoto() {
    return this.generate(false)
  },

  generateTransparent() {
    return this.generate(true)
  },

  async generate(transparent: boolean) {
    const page = this.exportPage
    if (!page?.visible || !this.data.canGenerate || this.data.saving) return
    this.setData({ saveError: '' })
    try {
      await exportStore.generate(transparent)
    } catch (error) {
      if (this.exportPage === page) {
        this.setData({ actionError: error instanceof Error ? error.message : '无法生成图片，请重试。' })
      }
    }
  },

  backFromCheck() {
    if (!this.data.saving) exportStore.clearResult()
  },

  async saveResult() {
    const page = this.exportPage
    if (!page || this.data.saving || !exportStore.state.result?.ok) return
    this.setData({ saving: true, saveError: '' })
    try {
      const outcome = await exportStore.save()
      if (this.exportPage !== page) return
      if (outcome === 'saved') {
        exportStore.clearResult()
        this.setData({ saved: true })
      } else if (outcome === 'denied') {
        this.setData({ saveError: '请在设置中允许写入相册后重试。' })
      }
    } catch (error) {
      if (this.exportPage === page) {
        this.setData({ saveError: error instanceof Error ? error.message : '无法保存图片，请重试。' })
      }
    } finally {
      if (this.exportPage === page) this.setData({ saving: false })
    }
  },
})
