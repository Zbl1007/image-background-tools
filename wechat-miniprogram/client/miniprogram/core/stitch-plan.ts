import { measureStrip, type Piece } from './stitch-edit'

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

export function planStitch(items: Piece[], width: number, gap: number) {
  const { height, heights, overflow } = measureStrip(items, width, gap, STITCH_LIMITS)
  if (overflow) {
    throw new Error('长图超过可导出尺寸（高度 15000 px、总计 1600 万像素）。请减小输出宽度或间距，或移除部分图片。')
  }
  return { width, height, heights }
}
