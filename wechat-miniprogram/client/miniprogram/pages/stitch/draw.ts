import { orientationTransform, orientedSize } from '../../core/orientation'
import { captureRows, MASK_COLOR, projectMask, sampleSize } from '../../core/stitch-edit'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import type { ChosenImage } from '../../services/media'
import type { StitchItem } from './store'

type Context2D = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D

export function uprightPiece(item: StitchItem) {
  return { ...orientedSize(item.width, item.height, item.orientation), top: item.top, bottom: item.bottom }
}

export function drawUpright(
  ctx: Context2D, image: WechatMiniprogram.Image, source: ChosenImage,
  width: number, height: number, top = 0,
): void {
  const upright = orientedSize(source.width, source.height, source.orientation)
  const scaleX = width / upright.width
  const scaleY = height / upright.height
  const [a, b, c, d, x, y] = orientationTransform(source.orientation, source.width, source.height)

  // Apply EXIF orientation, then scale to the planned rectangle and offset it down the strip.
  ctx.setTransform(scaleX * a, scaleY * b, scaleX * c, scaleY * d, scaleX * x, top + scaleY * y)
  ctx.drawImage(image, 0, 0, source.width, source.height)
}

export function drawPiece(
  ctx: Context2D, image: WechatMiniprogram.Image, item: StitchItem, width: number, height: number, top: number,
): void {
  const source = uprightPiece(item)
  const cropped = item.top || item.bottom
  if (cropped) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, top, width, height)
    ctx.clip()
  }
  const scale = height / (source.height - item.top - item.bottom)
  drawUpright(ctx, image, item, width, source.height * scale, top - item.top * scale)
  if (cropped) ctx.restore()
  if (!item.masks.length) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = MASK_COLOR
  for (const mask of item.masks) {
    const rect = projectMask(source, mask, width, height)
    if (rect) ctx.fillRect(rect.x, top + rect.y, rect.width, rect.height)
  }
}

export function readRows(item: StitchItem, isCurrent: () => boolean) {
  const source = uprightPiece(item)
  const { width, height } = sampleSize(source)
  return withWorkCanvas(width, height, async (canvas) => {
    try {
      if (!isCurrent()) return
      const image = await loadImage(canvas, item.path)
      if (!isCurrent()) return
      const ctx = canvas.getContext('2d')
      drawUpright(ctx, image, item, width, height)
      return captureRows(source, ctx.getImageData(0, 0, width, height).data)
    } finally {
      canvas.width = 1
      canvas.height = 1
    }
  })
}

export async function drawThumbnail(source: ChosenImage, isCurrent: () => boolean): Promise<string | undefined> {
  const upright = orientedSize(source.width, source.height, source.orientation)
  const scale = Math.min(1, 480 / upright.width, 960 / upright.height)
  const width = Math.max(1, Math.round(scale * upright.width))
  const height = Math.max(1, Math.round(scale * upright.height))

  return withWorkCanvas(width, height, async (canvas) => {
    try {
      if (!isCurrent()) return
      const image = await loadImage(canvas, source.path)
      if (!isCurrent()) return
      drawUpright(canvas.getContext('2d'), image, source, width, height)
      const { path } = await encodeCanvas(canvas, 'png')
      return path
    } finally {
      canvas.width = 1
      canvas.height = 1
    }
  })
}
