import { boxBlur, composite } from '../miniprogram/core/mask'

test('zero radius returns a copy', () => {
  const mask = new Uint8ClampedArray([12, 42, 255])
  const blurred = boxBlur(mask, 3, 1, 0)

  expect(blurred).toEqual(mask)
  expect(blurred).not.toBe(mask)
  blurred[0] = 0
  expect(mask[0]).toBe(12)
})

test('blur replicates border pixels and rounds the two-dimensional average once', () => {
  const mask = new Uint8ClampedArray([255, 0, 0, 0])
  expect([...boxBlur(mask, 2, 2, 1)]).toEqual([113, 57, 57, 28])
  expect([...boxBlur(new Uint8ClampedArray([42]), 1, 1, 3)]).toEqual([42])
  expect([...boxBlur(new Uint8ClampedArray([0, 0, 14, 0]), 2, 2, 3)]).toEqual([3, 3, 5, 3])
  expect([...mask]).toEqual([255, 0, 0, 0])
})

test('a zero mask over a solid background shows only the background', () => {
  const rgba = new Uint8ClampedArray([10, 20, 30, 255])
  composite(rgba, new Uint8ClampedArray([0]), [255, 255, 255])
  expect([...rgba]).toEqual([255, 255, 255, 255])
})

test('uses both source alpha and mask for blending or transparency', () => {
  const mask = new Uint8ClampedArray([128, 255])
  const transparent = new Uint8ClampedArray([200, 100, 40, 128, 0, 30, 255, 0])
  const solid = transparent.slice()
  composite(transparent, mask, null)
  composite(solid, mask, [40, 20, 0])

  expect([...transparent]).toEqual([200, 100, 40, 64, 0, 30, 255, 0])
  expect([...solid]).toEqual([80, 40, 10, 255, 40, 20, 0, 255])
})
