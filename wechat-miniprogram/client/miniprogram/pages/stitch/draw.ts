import { orientationTransform, orientedSize } from '../../core/orientation'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import type { ChosenImage } from '../../services/media'

type Context2D = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D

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
