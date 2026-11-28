export const STITCH_LIMITS = {
  maxImages: 30,
  maxWidth: 1440,
  maxHeight: 15000,
  maxPixels: 16_000_000,
  maxGap: 500,
} as const

export function defaultWidth(widths: number[]): number {
  return Math.min(STITCH_LIMITS.maxWidth, Math.max(...widths))
}

export function planStitch(
  items: { width: number; height: number }[], width: number, gap: number,
): { width: number; height: number; heights: number[] } {
  if (!Number.isInteger(width) || width < 1 || width > STITCH_LIMITS.maxWidth) {
    throw new Error('输出宽度须为 1–1440 的整数像素。')
  }
  if (!Number.isInteger(gap) || gap < 0 || gap > STITCH_LIMITS.maxGap) {
    throw new Error('图片间距须为 0–500 的整数像素。')
  }
  if (items.length === 0) throw new Error('请至少选择 1 张图片。')
  if (items.length > STITCH_LIMITS.maxImages) throw new Error('最多选择 30 张图片。')

  const heights = items.map(({ width: sourceWidth, height: sourceHeight }) => {
    if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error('图片尺寸无效，请重新选择图片。')
    }
    return Math.max(1, Math.round(sourceHeight * width / sourceWidth))
  })
  const height = heights.reduce((sum, value) => sum + value, gap * (items.length - 1))
  if (height > STITCH_LIMITS.maxHeight || width * height > STITCH_LIMITS.maxPixels) {
    throw new Error('长图超过可导出尺寸（高度 15000 px、总计 1600 万像素）。请减小输出宽度或间距，或移除部分图片。')
  }
  return { width, height, heights }
}
