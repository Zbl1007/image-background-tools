import { chooseImages, previewImage } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { ResizeStore } from './store'

function fileSize(filePath: string): Promise<string> {
  return new Promise(resolve => wx.getFileSystemManager().getFileInfo({
    filePath,
    success: ({ size }) => resolve(`${(size / 1000).toFixed(1)} KB`),
    fail: () => resolve(''),
  }))
}

Page({
  data: {
    ...new ResizeStore().state,
    formats: ['jpg', 'png'], percentages: [50, 75, 100], limits: [20, 50, 100, 200],
    validationError: '', error: '', saveError: '', saved: false, sourceSize: '', ready: false, choosing: false,
    previewWidth: 0, previewHeight: 0,
  },
  store: undefined as ResizeStore | undefined,

  onLoad() { this.store = new ResizeStore() },
  onCanvasReady() { this.setData({ ready: true }) },
  onHide() {
    if (this.store?.state.generating) this.store.clear()
    this.setData({ ready: false })
  },
  onUnload() {
    this.store?.dispose()
    this.store = undefined
  },
  refresh() {
    const store = this.store
    if (!store) return
    const { width, height } = store.state.original
    const scale = width && height ? Math.min(672 / width, 382 / height) : 0
    this.setData({
      ...store.state, validationError: store.state.path ? store.error ?? '' : '', error: '', saveError: '', saved: false,
      previewWidth: Math.max(1, Math.round(width * scale)), previewHeight: Math.max(1, Math.round(height * scale)),
    })
  },
  async choose() {
    if (!this.store || this.data.choosing || this.data.saving || this.data.generating) return
    this.setData({ choosing: true, error: '' })
    try {
      const [image] = await chooseImages(1, ['album'])
      if (!image) return
      if (!this.store) return releaseTempFile(image.path)
      this.store.select(image)
      this.refresh()
      this.setData({ sourceSize: '' })
      const sourceSize = await fileSize(image.path)
      if (this.store?.state.path === image.path) this.setData({ sourceSize })
    } catch (error) {
      if (this.store) this.setData({ error: (error as Error).message })
    } finally {
      if (this.store) this.setData({ choosing: false })
    }
  },
  async preview() {
    if (!this.data.path || this.data.generating || this.data.choosing) return
    this.setData({ error: '' })
    try { await previewImage(this.data.path) }
    catch (error) { if (this.store) this.setData({ error: (error as Error).message }) }
  },
  scale(event: WechatMiniprogram.TouchEvent) {
    this.store?.scale(Number(event.currentTarget.dataset.percent))
    this.refresh()
  },
  lock() {
    this.store?.lock(!this.data.locked)
    this.refresh()
  },
  edit(event: WechatMiniprogram.Input) {
    const field = event.currentTarget.dataset.field
    const value = event.detail.value
    if (field === 'width' || field === 'height') this.store?.resize(field, Number(value))
    else if (field === 'minKB' || field === 'limitKB') this.store?.configure({ [field]: value ? Number(value) : null })
    this.refresh()
  },
  formatChanged(event: WechatMiniprogram.TouchEvent) {
    this.store?.configure({ format: event.currentTarget.dataset.format })
    this.refresh()
  },
  limit(event: WechatMiniprogram.TouchEvent) {
    this.store?.configure({ limitKB: Number(event.currentTarget.dataset.kb) || null })
    this.refresh()
  },
  async generate() {
    const store = this.store
    if (!store?.state.path || store.error || !this.data.ready || this.data.choosing ||
        store.state.generating || store.state.saving) return
    try {
      const operation = store.generate()
      this.refresh()
      await operation
      this.refresh()
    } catch (error) {
      if (this.store) this.setData({ generating: false, error: (error as Error).message })
    }
  },
  retryJpg() {
    if (!this.store?.state.result?.canRetryJpg || !this.data.ready || this.data.saving) return
    this.store.configure({ format: 'jpg' })
    return this.generate()
  },
  back() {
    this.store?.clear()
    this.refresh()
  },
  async save() {
    if (!this.store?.state.result?.ok || this.data.saving) return
    this.setData({ saving: true, saveError: '' })
    try {
      const outcome = await this.store.save()
      if (!this.store) return
      this.refresh()
      this.setData({ saved: outcome === 'saved', saveError: outcome === 'denied' ? '需要相册权限才能保存图片。' : '' })
    } catch (error) {
      if (this.store) this.setData({ saving: false, saveError: (error as Error).message })
    }
  },
})
