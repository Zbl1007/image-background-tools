import { parseHex, PRESET_COLORS } from '../../core/color'

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    value: { type: String, value: '#FFFFFF' },
    showCustom: { type: Boolean, value: true },
  },
  data: {
    presets: PRESET_COLORS,
    selectedHex: '#FFFFFF',
    customInput: '',
    error: '',
  },
  observers: {
    value(value: string) {
      const hex = parseHex(value) ?? ''
      const isPreset = PRESET_COLORS.some((preset) => preset.hex === hex)
      this.setData({ selectedHex: hex, customInput: isPreset ? '' : hex, error: '' })
    },
  },
  methods: {
    selectPreset(event: WechatMiniprogram.BaseEvent) {
      const hex: string = event.currentTarget.dataset.hex
      this.setData({ customInput: '', error: '' })
      this.triggerEvent('change', { hex })
    },
    editCustom(event: WechatMiniprogram.Input) {
      this.setData({ customInput: event.detail.value, error: '' })
    },
    applyCustom() {
      const hex = parseHex(this.data.customInput)
      if (hex === null) {
        this.setData({ error: '请输入 3 位或 6 位色号，例如 #FFFFFF。' })
        return
      }

      this.setData({ customInput: hex, error: '' })
      this.triggerEvent('change', { hex })
    },
  },
})
