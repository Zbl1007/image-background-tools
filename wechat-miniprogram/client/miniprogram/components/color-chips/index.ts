import { hexToRgb, parseHex, PRESET_COLORS } from '../../core/color'

const presets = PRESET_COLORS.map((preset) => {
  const [red, green, blue] = hexToRgb(preset.hex)
  const light = 0.299 * red + 0.587 * green + 0.114 * blue > 160
  return { ...preset, light }
})

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    value: { type: String, value: '#FFFFFF' },
    showCustom: { type: Boolean, value: true },
  },
  data: {
    presets,
    selectedHex: '#FFFFFF',
    showInput: false,
    customInput: '',
    error: '',
  },
  observers: {
    value(value: string) {
      const hex = parseHex(value) ?? ''
      const isPreset = PRESET_COLORS.some((preset) => preset.hex === hex)
      this.setData({ selectedHex: hex, showInput: !isPreset, customInput: isPreset ? '' : hex, error: '' })
    },
  },
  methods: {
    toggleInput() {
      this.setData({ showInput: !this.data.showInput, error: '' })
    },
    selectPreset(event: WechatMiniprogram.BaseEvent) {
      const hex: string = event.currentTarget.dataset.hex
      this.setData({ showInput: false, customInput: '', error: '' })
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
