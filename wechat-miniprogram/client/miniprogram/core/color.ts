export const PRESET_COLORS: ReadonlyArray<{ name: string; hex: string }> = [
  { name: '纯白', hex: '#FFFFFF' },
  { name: '奶油', hex: '#F4EBDD' },
  { name: '浅灰', hex: '#E4E7EB' },
  { name: '深黑', hex: '#242A26' },
  { name: '证件蓝', hex: '#438EDB' },
  { name: '证件红', hex: '#D94646' },
  { name: '鼠尾草', hex: '#DCE7D8' },
  { name: '浅粉', hex: '#F3DDE1' },
]

export function parseHex(input: string): string | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim())
  if (!match) return null

  const digits = match[1].toUpperCase()
  if (digits.length === 6) return `#${digits}`

  const [red, green, blue] = digits
  return `#${red}${red}${green}${green}${blue}${blue}`
}

export function hexToRgb(hex: string): [number, number, number] {
  const color = parseHex(hex)
  if (color === null) throw new Error('请输入 3 位或 6 位色号，例如 #FFFFFF。')

  return [
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
  ]
}

// 影棚里挂的背景纸只取三成颜色，避免和前面的照片抢眼。
export function paperTint(hex: string): string {
  const blank = [250, 249, 248]
  const mixed = hexToRgb(hex).map((channel, index) => Math.round(channel * 0.3 + blank[index] * 0.7))
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

export function colorName(hex: string): string {
  const color = parseHex(hex)
  return PRESET_COLORS.find((preset) => preset.hex === color)?.name ?? hex
}
