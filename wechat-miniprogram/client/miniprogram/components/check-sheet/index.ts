import { previewImage } from '../../services/media'

Component({
  options: { styleIsolation: 'apply-shared', virtualHost: true },
  properties: {
    show: Boolean,
    imagePath: String,
    format: String,
    width: Number,
    height: Number,
    bytes: Number,
    ok: Boolean,
    saving: Boolean,
    canRetryJpg: Boolean,
    reason: String,
  },
  data: { kilobytes: '0.0', previewError: '' },
  observers: {
    bytes(bytes: number) {
      this.setData({ kilobytes: (bytes / 1000).toFixed(1) })
    },
  },
  methods: {
    async preview() {
      if (!this.data.imagePath || this.data.saving) return
      this.setData({ previewError: '' })
      try {
        await previewImage(this.data.imagePath)
      } catch {
        this.setData({ previewError: '无法预览图片，请重试。' })
      }
    },
    save() {
      if (this.data.show && this.data.ok && !this.data.saving) this.triggerEvent('save')
    },
    retryJpg() {
      if (this.data.show && !this.data.ok && this.data.canRetryJpg && !this.data.saving) this.triggerEvent('retryjpg')
    },
    back() {
      if (!this.data.saving) this.triggerEvent('back')
    },
    stopTap() {},
  },
})
