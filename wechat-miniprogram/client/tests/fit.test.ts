import { geometry, lockedPair, SIZE_PRESETS, validateSize } from '../miniprogram/core/fit'

test('contain centers the photo with room for padding', () => {
  expect(geometry(852, 480, 295, 413, 'contain')).toEqual({
    sx: 0, sy: 0, sw: 852, sh: 480,
    dx: 0, dy: expect.closeTo(123.4, 1), dw: 295, dh: expect.closeTo(166.2, 1),
  })
})

test('cover uses the selected crop position along either axis', () => {
  expect(geometry(852, 480, 295, 413, 'cover', 0, 0).sx).toBe(0)
  expect(geometry(852, 480, 295, 413, 'cover', 1, 0.5).sx).toBeCloseTo(852 - 480 * 295 / 413, 3)
  expect(geometry(200, 400, 200, 100, 'cover', 0.5, 1)).toEqual({
    sx: 0, sy: 300, sw: 200, sh: 100, dx: 0, dy: 0, dw: 200, dh: 100,
  })
  expect(geometry(200, 400, 200, 100, 'cover').sy).toBe(150)
})

test('keeps the planned export presets', () => {
  expect(SIZE_PRESETS).toEqual([
    { id: 'original', label: '保持原图' },
    { id: '295x413', w: 295, h: 413 },
    { id: '413x579', w: 413, h: 579 },
    { id: '480x640', w: 480, h: 640 },
  ])
})

test('validates both integer dimensions and the total pixel count', () => {
  const message = '宽高须为 1–16384 的整数，总像素不超过 1600 万。'
  expect(validateSize(16384, 1)).toBeNull()
  expect(validateSize(4000, 4000)).toBeNull()
  expect(validateSize(4001, 4000)).toBe(message)
  expect(validateSize(1, 16385)).toBe(message)
  expect(validateSize(0, 160)).toBe(message)
  expect(validateSize(240, 1.5)).toBe(message)
  expect(validateSize(NaN, 160)).toBe(message)
})

test('rounds the locked side and keeps it at least one pixel', () => {
  expect(lockedPair('w', 426, 852 / 480)).toBe(240)
  expect(lockedPair('h', 250, 295 / 413)).toBe(179)
  expect(lockedPair('w', 1, 10)).toBe(1)
})
