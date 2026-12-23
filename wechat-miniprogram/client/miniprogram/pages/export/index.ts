import { describeSpec, type PhotoSpec } from '../../core/photo-spec'
import { releaseTempFile } from '../../services/temp-files'
import { cutoutStore, type CutoutState } from '../cutout/store'
import { batchChoices, printDetails, readRequirements, sizePresets } from './options'
import { exportStore, type ExportDraft, type ExportState } from './store'

type Photo = NonNullable<CutoutState['photo']>
// Drafts are tied to this selection only. A reused temp path is not an identity.
const drafts = new WeakMap<Photo, ExportDraft>()

interface Preview {
  key: string
  timer?: ReturnType<typeof setTimeout>
  path?: string
}

interface ExportPage {
  visible: boolean
  canvasReady: boolean
  photo: Photo | null
  pendingSpec?: Partial<PhotoSpec>
  batchKey?: string
  preview?: Preview
  unsubscribe?: () => void
}

const STAGE_RATIO = 8 / 5
const PREVIEW_PERCENT = 92
const KB_PRESETS = [20, 50, 100, 200]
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
    presets: sizePresets(null),
    formats,
    fits,
    kbPresets: KB_PRESETS,
    presetIndex: 0,
    hasSource: false,
    hasMask: false,
    canGenerate: false,
    canRetryJpg: false,
    canShare: false,
    showRequirements: false,
    requirementSummary: '',
    warnings: [] as string[],
    extra: '',
    sizes: [] as ReturnType<typeof batchChoices>['sizes'],
    colors: [] as ReturnType<typeof batchChoices>['colors'],
    savedCount: 0,
    printSummary: '',
    printError: '',
    enlarged: false,
    canPrint: false,
    showFit: false,
    cropAxis: '',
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

  onLoad(options = {} as Record<string, string | undefined>) {
    const specOnly = options.mode === 'spec'
    const photo = specOnly ? null : cutoutStore.state.photo
    const page: ExportPage = { visible: false, canvasReady: false, photo }
    this.exportPage = page
    const spec = photo && cutoutStore.consumeSpec()
    const draft = photo && !spec ? drafts.get(photo) : undefined
    exportStore.setSource(photo ? cutoutStore.exportSource() : null, draft, specOnly)
    if (spec) exportStore.applySpec(spec)
    if (specOnly) wx.setNavigationBarTitle({ title: '制作报名照规格' })
    this.setData({ presets: sizePresets(photo) })
    page.unsubscribe = exportStore.subscribe((state) => this.showState(state))
  },

  onShareAppMessage() {
    const code = exportStore.specCode
    return {
      title: code ? describeSpec(exportStore.state) : '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: code ? `/pages/cutout/index?spec=${code}` : '/pages/cutout/index',
      imageUrl: '/assets/portrait.jpg',
    }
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
    exportStore.stopBatch()
  },

  onUnload() {
    const page = this.exportPage
    this.exportPage = undefined
    if (!page) return
    if (page.photo) drafts.set(page.photo, exportStore.draft)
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
    const canRender = page.canvasReady && exportStore.hasSource && !state.generating && !state.batching
    const print = page.photo && this.data.extra === 'print' ? printDetails(state, page.photo) : undefined
    this.setData({
      ...state,
      ...print,
      presetIndex: Math.max(0, this.data.presets.findIndex(({ id }) => id === state.preset)),
      hasSource: exportStore.hasSource,
      hasMask: exportStore.hasMask,
      canGenerate: canRender && !validationError,
      canPrint: canRender && Boolean(print?.printSummary),
      canRetryJpg: exportStore.canRetryJpg,
      canShare: Boolean(exportStore.specCode),
      savedCount: state.batch.filter(item => item.status === '已保存').length,
      showFit: state.specOnly || exportStore.hasRatioMismatch,
      cropAxis: exportStore.cropAxis,
      compositionNote: exportStore.compositionNote,
      sizeError: sizeError ?? '',
      validationError: validationError ?? '',
      actionError: '',
      saved: false,
    })
    this.updatePreview(page, state)
    if (this.data.extra === 'batch') this.prepareBatch(page)
  },

  updatePreview(page: ExportPage, { width, height, fit, cropX, cropY, color }: ExportState) {
    if (!exportStore.hasSource || exportStore.sizeError) {
      releasePreview(page)
      this.setData({ previewPath: '', previewError: '' })
      return
    }
    if (!page.canvasReady) return

    const key = JSON.stringify([width, height, fit, cropX, cropY, color])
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
    const preset = this.data.presets[Number(event.detail.value)]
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

  changeMin(event: WechatMiniprogram.Input) {
    exportStore.setMin(event.detail.value ? Number(event.detail.value) : null)
  },

  changeLimit(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    exportStore.setLimit(event.detail.value ? Number(event.detail.value) : null)
  },

  chooseLimit(event: WechatMiniprogram.BaseEvent) {
    const limit = Number(event.currentTarget.dataset.kb)
    if (KB_PRESETS.includes(limit)) exportStore.setLimit(exportStore.state.limitKB === limit ? null : limit)
  },

  toggleRequirements() {
    if (this.exportPage) this.exportPage.pendingSpec = undefined
    this.setData({ showRequirements: !this.data.showRequirements, requirementSummary: '', warnings: [] })
  },

  editRequirements(event: WechatMiniprogram.Input) {
    if (!this.exportPage) return
    const { values, summary, warnings, blocked } = readRequirements(event.detail.value)
    this.exportPage.pendingSpec = !blocked && summary ? values : undefined
    this.setData({ requirementSummary: blocked ? '' : summary, warnings })
  },

  applyRequirements() {
    const spec = this.exportPage?.pendingSpec
    if (!spec) return
    if (spec.color && exportStore.hasSource) cutoutStore.setColor(spec.color)
    exportStore.applySpec(spec)
    this.toggleRequirements()
  },

  toggleColor(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    if (this.data.specOnly) exportStore.applySpec({ color: event.detail.value ? '#FFFFFF' : null })
  },

  changeColor(event: WechatMiniprogram.CustomEvent<{ hex: string }>) {
    const color = event.detail.hex
    if (exportStore.hasMask) cutoutStore.setColor(color)
    exportStore.applySpec({ color })
  },

  toggleExtra(event: WechatMiniprogram.BaseEvent) {
    const page = this.exportPage
    if (!page?.photo || this.data.batching) return
    if (exportStore.state.generating) exportStore.clearResult()
    const { value } = event.currentTarget.dataset
    this.setData({ extra: value === this.data.extra ? '' : value })
    this.showState(exportStore.state)
  },

  prepareBatch(page: ExportPage) {
    const key = JSON.stringify(exportStore.draft)
    if (key === page.batchKey) return
    page.batchKey = key
    this.setData(batchChoices(exportStore.draft, exportStore.hasMask, cutoutStore.state.color))
    this.updateBatch()
  },

  toggleChoice(event: WechatMiniprogram.BaseEvent) {
    if (this.data.batching) return
    const { group, index } = event.currentTarget.dataset
    if (group !== 'sizes' && group !== 'colors') return
    const choices = group === 'sizes' ? this.data.sizes : this.data.colors
    this.setData({ [group]: choices.map((item, i) => i === Number(index) ? { ...item, selected: !item.selected } : item) })
    this.updateBatch()
  },

  updateBatch() {
    const sizes = this.data.sizes.filter(item => item.selected)
    const colors = this.data.colors.filter(item => item.selected).map(item => item.hex)
    exportStore.setBatch(sizes, colors)
  },

  saveBatch() {
    if (this.data.canGenerate && !this.data.saving) return exportStore.saveBatch()
  },

  stopBatch() {
    exportStore.stopBatch()
  },

  generatePrint() {
    return this.generate('print')
  },

  retryJpg() {
    return this.generate('retry')
  },

  generatePhoto() {
    return this.generate('photo')
  },

  generateTransparent() {
    return this.generate('transparent')
  },

  async generate(mode: 'photo' | 'transparent' | 'retry' | 'print') {
    const page = this.exportPage
    if (!page?.visible || this.data.saving || !(mode === 'print' ? this.data.canPrint : this.data.canGenerate)) return
    this.setData({ saveError: '' })
    try {
      if (mode === 'print') await exportStore.generatePrint()
      else if (mode === 'retry') await exportStore.retryJpg()
      else await exportStore.generate(mode === 'transparent')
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
