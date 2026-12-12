import { encodeWithin, type EncodeResult } from '../../core/kb-search'
import { checkBytes, type PhotoSpec } from '../../core/photo-spec'
import { planPrint, type PrintSheet } from '../../core/print-layout'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { readImageInfo } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { withComposedPhoto, type ExportSource } from './draw'

export type OutputOptions = PhotoSpec & { cropX: number; cropY: number }
export type ExportResult = EncodeResult & Pick<PhotoSpec, 'width' | 'height' | 'format'>
export type OutputKind = 'photo' | 'transparent' | 'print'

function printSheet(paper: PrintSheet, tile: string, isCurrent: () => boolean) {
  return withWorkCanvas(paper.width, paper.height, async (canvas) => {
    try {
      if (!isCurrent()) return
      const image = await loadImage(canvas, tile)
      if (!isCurrent()) return
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(0, 0, paper.width, paper.height)
      for (const { x, y, width, height } of paper.tiles) ctx.drawImage(image, x, y, width, height)
      ctx.beginPath()
      ctx.strokeStyle = '#777777'
      ctx.lineWidth = 1
      for (const [x, y, endX, endY] of paper.lines) {
        ctx.moveTo(x, y)
        ctx.lineTo(endX, endY)
      }
      ctx.stroke()
      return await encodeCanvas(canvas, 'jpg', 0.98)
    } finally {
      canvas.width = 1
      canvas.height = 1
    }
  })
}

// The caller owns only the returned file. All intermediate and stale files
// (including the lossless print tile) are disposed of before this resolves.
export async function renderOutput(
  source: ExportSource, options: OutputOptions, kind: OutputKind, isCurrent: () => boolean,
): Promise<ExportResult | undefined> {
  const paper = kind === 'print' ? planPrint(options.width, options.height) : null
  const transparent = kind === 'transparent'
  const format = paper ? 'jpg' : transparent ? 'png' : options.format
  const { width, height } = paper ?? options
  const attempts = new Set<string>()
  try {
    let encoded: EncodeResult | undefined
    if (paper) {
      // Release the composition lock before acquiring the same node for the sheet.
      const tile = await withComposedPhoto(source, options, { ...options, transparent }, isCurrent,
        (canvas) => encodeCanvas(canvas, 'png'))
      if (!tile) return
      attempts.add(tile.path)
      if (!isCurrent()) return
      const sheet = await printSheet(paper, tile.path, isCurrent)
      if (!sheet) return
      attempts.add(sheet.path)
      encoded = { ...sheet, quality: 0.98, ok: true }
    } else {
      encoded = await withComposedPhoto(source, options, { width, height, transparent }, isCurrent,
        (canvas) => encodeWithin(async (quality) => {
          if (!isCurrent()) throw new Error('图片或设置已变化，请重新生成。')
          const file = await encodeCanvas(canvas, format, quality)
          attempts.add(file.path)
          return file
        }, format, options.limitKB === null ? null : options.limitKB * 1000, undefined, (options.minKB ?? 0) * 1000))
    }
    if (!encoded || !isCurrent()) return
    const actual = await readImageInfo(encoded.path)
    if (!isCurrent()) return
    if (actual.width !== width || actual.height !== height || actual.type !== (format === 'jpg' ? 'jpeg' : 'png')) {
      throw new Error('生成文件的格式或尺寸与设置不符，请重新生成。')
    }
    const reason = encoded.reason ?? checkBytes(encoded.size, paper ? null : options.minKB, paper ? null : options.limitKB)
    attempts.delete(encoded.path)
    return { ...encoded, width, height, format, ...(reason ? { ok: false, reason } : {}) }
  } finally {
    for (const path of attempts) releaseTempFile(path)
  }
}
