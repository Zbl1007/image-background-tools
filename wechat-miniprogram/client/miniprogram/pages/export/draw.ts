import { geometry, type Fit } from '../../core/fit'
import { boxBlur } from '../../core/mask'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { releaseTempFile } from '../../services/temp-files'
import type { cutoutStore } from '../cutout/store'

export type ExportSource = ReturnType<typeof cutoutStore.exportSource>

interface Composition {
  width: number
  height: number
  fit: Fit
  cropX: number
  cropY: number
}

async function makeAlphaMask(canvas: WechatMiniprogram.Canvas, source: ExportSource, maskPath: string) {
  const { width, height, feather } = source
  const image = await loadImage(canvas, maskPath)
  if (image.width !== width || image.height !== height) {
    throw new Error('蒙版尺寸与照片不一致，请返回证件照页重新抠图。')
  }

  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0, width, height)
  const pixels = ctx.getImageData(0, 0, width, height)
  const gray = new Uint8ClampedArray(width * height)
  for (let i = 0; i < gray.length; i++) gray[i] = pixels.data[i * 4]
  const alpha = feather === 0 ? gray : boxBlur(gray, width, height, feather)
  for (let i = 0, offset = 0; i < alpha.length; i++, offset += 4) {
    pixels.data[offset] = 255
    pixels.data[offset + 1] = 255
    pixels.data[offset + 2] = 255
    pixels.data[offset + 3] = alpha[i]
  }
  ctx.putImageData(pixels, 0, 0)
  const { path } = await encodeCanvas(canvas, 'png')
  return path
}

// Use the documented 2D node for both passes. Convert grayscale to alpha at
// the source size, then apply the same crop to the photo and the alpha mask.
export function withComposedPhoto<T>(
  source: ExportSource,
  settings: Composition,
  output: { width: number; height: number; transparent: boolean },
  isCurrent: () => boolean,
  encode: (canvas: WechatMiniprogram.Canvas) => Promise<T>,
): Promise<T | undefined> {
  const { width, height, transparent } = output
  const { maskPath } = source
  const initial = maskPath ? source : output

  return withWorkCanvas(initial.width, initial.height, async (canvas) => {
    let alphaPath: string | undefined
    try {
      if (!isCurrent()) return
      const photo = await loadImage(canvas, source.photoPath)
      if (!isCurrent()) return

      if (maskPath) alphaPath = await makeAlphaMask(canvas, source, maskPath)
      if (!isCurrent()) return
      const mask = alphaPath ? await loadImage(canvas, alphaPath) : null
      if (!isCurrent()) return
      if (mask) {
        // Keep intermediate allocations below the pixel cap while changing both dimensions.
        canvas.width = 1
        canvas.height = height
        canvas.width = width
      }

      const { sx, sy, sw, sh, dx, dy, dw, dh } = geometry(
        source.width, source.height, settings.width, settings.height, settings.fit, settings.cropX, settings.cropY,
      )
      const scaleX = width / settings.width
      const scaleY = height / settings.height
      const rect = [sx, sy, sw, sh, dx * scaleX, dy * scaleY, dw * scaleX, dh * scaleY] as const
      const ctx = canvas.getContext('2d')
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.globalCompositeOperation = 'source-over'
      ctx.drawImage(photo, ...rect)

      if (mask) {
        ctx.globalCompositeOperation = 'destination-in'
        ctx.drawImage(mask, ...rect)
      }
      if (!transparent) {
        ctx.globalCompositeOperation = 'destination-over'
        ctx.fillStyle = source.color
        ctx.fillRect(0, 0, width, height)
      }
      ctx.globalCompositeOperation = 'source-over'
      return await encode(canvas)
    } finally {
      canvas.width = 1
      canvas.height = 1
      if (alphaPath) releaseTempFile(alphaPath)
    }
  })
}
