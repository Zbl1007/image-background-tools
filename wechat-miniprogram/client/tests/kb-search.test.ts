import { encodeWithin } from '../miniprogram/core/kb-search'

test('quality 0.10 still too big blocks save', async () => {
  const encode = vi.fn(async (quality: number) => ({ path: String(quality), size: 30_000 }))
  const result = await encodeWithin(encode, 'jpg', 20_000)

  expect(result).toEqual({
    path: '0.1', size: 30_000, quality: 0.10, ok: false,
    reason: 'JPG 在最低画质下仍超过 20.0 KB，请减少像素后重试。',
  })
  expect(encode.mock.calls).toEqual([[0.98], [0.10]])
})

test('png over limit is not ok', async () => {
  const encode = vi.fn(async () => ({ path: 'p', size: 30_000 }))
  const result = await encodeWithin(encode, 'png', 20_000)

  expect(result).toEqual({
    path: 'p', size: 30_000, quality: null, ok: false,
    reason: 'PNG 无损格式超过 20.0 KB，可改选 JPG 或减少像素。',
  })
  expect(encode).toHaveBeenCalledExactlyOnceWith(0.98)
})

test('binary search keeps the best quality under the limit', async () => {
  const calls: number[] = []
  const steps: number[] = []
  const result = await encodeWithin(async (quality) => {
    calls.push(quality)
    return { path: String(quality), size: Math.round(quality * 100_000) }
  }, 'jpg', 50_000, (step) => steps.push(step))

  expect(result.ok).toBe(true)
  expect(result.size).toBeLessThanOrEqual(50_000)
  expect(result.quality).toBeGreaterThan(0.49)
  expect(result.path).toBe(String(result.quality))
  expect(calls.length).toBe(12)
  expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
})

test('keeps full quality when there is no limit or the file fits exactly', async () => {
  const encode = vi.fn(async () => ({ path: 'full', size: 20_000 }))
  const jpg = await encodeWithin(encode, 'jpg', null)
  const png = await encodeWithin(encode, 'png', 20_000)

  expect(jpg).toEqual({ path: 'full', size: 20_000, quality: 0.98, ok: true })
  expect(png).toEqual({ path: 'full', size: 20_000, quality: null, ok: true })
  expect(encode.mock.calls).toEqual([[0.98], [0.98]])
})
