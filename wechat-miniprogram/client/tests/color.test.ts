import { colorName, hexToRgb, paperTint, parseHex, PRESET_COLORS } from '../miniprogram/core/color'

test('keeps the desktop palette in order', () => {
  expect(PRESET_COLORS).toEqual([
    { name: '纯白', hex: '#FFFFFF' },
    { name: '奶油', hex: '#F4EBDD' },
    { name: '浅灰', hex: '#E4E7EB' },
    { name: '深黑', hex: '#242A26' },
    { name: '证件蓝', hex: '#438EDB' },
    { name: '证件红', hex: '#D94646' },
    { name: '鼠尾草', hex: '#DCE7D8' },
    { name: '浅粉', hex: '#F3DDE1' },
  ])
})

test('normalizes short and full hex colors', () => {
  expect(parseHex('abc')).toBe('#AABBCC')
  expect(parseHex('#438edb')).toBe('#438EDB')
  expect(parseHex(' f4ebdd ')).toBe('#F4EBDD')
  expect(parseHex(' #f00 ')).toBe('#FF0000')
})

test.each(['#12', '#1234', 'ghijkl', '##fff', ''])('rejects invalid hex %j', (hex) => {
  expect(parseHex(hex)).toBeNull()
})

test('decodes RGB channels and looks up only presets', () => {
  expect(hexToRgb('#438EDB')).toEqual([67, 142, 219])
  expect(hexToRgb('abc')).toEqual([170, 187, 204])
  expect(colorName('438edb')).toBe('证件蓝')
  expect(colorName('#123abc')).toBe('#123abc')
})

test('tints the backdrop paper lightly enough to keep the photo in front', () => {
  expect(PRESET_COLORS.map(({ hex }) => paperTint(hex)).slice(0, 5)).toEqual(['#FCFBFA', '#F8F5F0', '#F3F4F4', '#BABBB9', '#C3D9EF'])
})
