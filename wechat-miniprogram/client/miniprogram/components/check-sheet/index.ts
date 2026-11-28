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
    reason: String,
  },
  data: { kilobytes: '0.0' },
  observers: {
    bytes(bytes: number) {
      this.setData({ kilobytes: (bytes / 1000).toFixed(1) })
    },
  },
  methods: {
    save() {
      if (this.data.show && this.data.ok) this.triggerEvent('save')
    },
    back() {
      this.triggerEvent('back')
    },
    stopTap() {},
  },
})
