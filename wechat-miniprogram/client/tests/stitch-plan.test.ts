import { defaultWidth, planStitch, STITCH_LIMITS } from '../miniprogram/core/stitch-plan'

test('sets the planned limits and chooses the widest input up to 1440', () => {
  expect(STITCH_LIMITS).toEqual({ maxImages: 30, maxWidth: 1440, maxHeight: 15000, maxPixels: 16_000_000, maxGap: 500 })
  expect(defaultWidth([300, 700, 450])).toBe(700)
  expect(defaultWidth([1441, 300])).toBe(1440)
})

test('scales the inputs and adds gaps only between them', () => {
  expect(planStitch([{ width: 300, height: 200 }, { width: 150, height: 300 }], 300, 10))
    .toEqual({ width: 300, height: 810, heights: [200, 600] })
  expect(planStitch([{ width: 100, height: 1 }], 1, 500)).toEqual({ width: 1, height: 1, heights: [1] })
})

test('allows the output caps exactly and rejects either limit independently', () => {
  const message = new Error('长图超过可导出尺寸（高度 15000 px、总计 1600 万像素）。请减小输出宽度或间距，或移除部分图片。')
  expect(planStitch([{ width: 1, height: 15000 }], 1, 0).height).toBe(15000)
  expect(planStitch([{ width: 1280, height: 12500 }], 1280, 0).height).toBe(12500)
  expect(() => planStitch([{ width: 1, height: 15001 }], 1, 0)).toThrow(message)
  expect(() => planStitch([{ width: 1280, height: 12501 }], 1280, 0)).toThrow(message)
  expect(() => planStitch(Array(20).fill({ width: 100, height: 1000 }), 1440, 0)).toThrow('15000')
})

test('rejects invalid output widths and gaps', () => {
  const items = [{ width: 100, height: 100 }]
  const widthError = new Error('输出宽度须为 1–1440 的整数像素。')
  const gapError = new Error('图片间距须为 0–500 的整数像素。')
  expect(() => planStitch(items, 1441, 0)).toThrow(widthError)
  expect(() => planStitch(items, 0, 0)).toThrow(widthError)
  expect(() => planStitch(items, 1.5, 0)).toThrow(widthError)
  expect(() => planStitch(items, 100, -1)).toThrow(gapError)
  expect(() => planStitch(items, 100, 501)).toThrow(gapError)
  expect(() => planStitch(items, 100, 1.5)).toThrow(gapError)
})

test('rejects an empty list, too many inputs or unusable input dimensions', () => {
  expect(() => planStitch([], 100, 0)).toThrow(new Error('请至少选择 1 张图片。'))
  const items = Array.from({ length: 31 }, () => ({ width: 1, height: 1 }))
  expect(planStitch(items.slice(1), 1, 0).height).toBe(30)
  expect(() => planStitch(items, 1, 0)).toThrow(new Error('最多选择 30 张图片。'))
  expect(() => planStitch([{ width: 0, height: 1 }], 1, 0)).toThrow(new Error('图片尺寸无效，请重新选择图片。'))
})
