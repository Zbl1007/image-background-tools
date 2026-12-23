import { layout, placement, TEMPLATES, traceCell, type Cell, type Layout, type PhotoState } from '../../core/collage-layout'
import { orientationTransform } from '../../core/orientation'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import type { ChosenImage } from '../../services/media'
import type { CollagePhoto, CollageState } from './store'

type Context2D = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D
type SourceSize = Pick<ChosenImage, 'width' | 'height' | 'orientation'>

// 纸色、题字用色和黑胶片齿孔来自仓库根目录 collage.js 的 papers、inkOn 和 paintPaper。
export const PAPER_LOOKS = [
  { value: 'warm', name: '暖相纸', paper: '#F8F4EC' },
  { value: 'white', name: '写真白', paper: '#ffffff' },
  { value: 'film', name: '黑胶片', paper: '#252725' },
] as const

// 空格用深浅不同的相纸色区分，选中框和交点沿用界面的正红。
const BLANKS = ['#F0EBEE', '#E3DAE0', '#EAE3E8', '#DCCFD8']
const MARK = '#D23A29'

export type PaperLook = (typeof PAPER_LOOKS)[number]['value']

function captionInk(paper: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = parseInt(paper.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#222720' : '#ffffff'
}

export function drawPaper(
  ctx: Context2D, sheet: Layout, { paper, look, caption }: { paper: string; look: PaperLook; caption: string },
): void {
  const { width, height, unit, pad, footer } = sheet
  ctx.fillStyle = paper
  ctx.fillRect(0, 0, width, height)
  if (look === 'film' && pad >= unit * 0.02) {
    const holeWidth = Math.min(pad * 0.42, unit * 0.019)
    const holeHeight = holeWidth * 1.6
    const steps = Math.max(2, Math.floor((height - 2 * pad) / (unit * 0.09)))
    const x = (pad - holeWidth) / 2
    ctx.fillStyle = '#e5e2d9'
    for (let i = 0; i < steps; i++) {
      const y = pad + (i + 0.5) * (height - 2 * pad) / steps - holeHeight / 2
      ctx.fillRect(x, y, holeWidth, holeHeight)
      ctx.fillRect(width - x - holeWidth, y, holeWidth, holeHeight)
    }
  }

  const title = caption.trim()
  if (!title) return
  ctx.fillStyle = captionInk(paper)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const maxWidth = width - 2 * Math.max(pad, unit * 0.025)
  const fontSize = unit * 0.045
  const font = (size: number) => `500 ${size}px "Songti SC", "STSong", Georgia, serif`
  ctx.font = font(fontSize)
  const measured = ctx.measureText(title).width
  if (measured > maxWidth) ctx.font = font(fontSize * maxWidth / measured)
  ctx.fillText(title, width / 2, height - pad - footer / 2)
}

function drawOriented(ctx: Context2D, image: WechatMiniprogram.Image, source: SourceSize): void {
  ctx.transform(...orientationTransform(source.orientation, source.width, source.height))
  ctx.drawImage(image, 0, 0, source.width, source.height)
}

export function drawCell(
  ctx: Context2D, cell: Cell, frame: PhotoState, source: SourceSize, image: WechatMiniprogram.Image,
): void {
  // 取景在转正后的坐标系里计算，EXIF 矩阵只作用于原始像素。
  const view = placement(frame, cell)
  ctx.save()
  try {
    traceCell(ctx, cell)
    ctx.clip()
    ctx.translate(cell.x + cell.w / 2 + view.dx, cell.y + cell.h / 2 + view.dy)
    ctx.rotate(view.radians)
    ctx.transform(view.width / frame.w, 0, 0, view.height / frame.h, -view.width / 2, -view.height / 2)
    drawOriented(ctx, image, source)
  } finally {
    ctx.restore()
  }
}

export const PREVIEW_LONG_EDGE = 720

// 只在预览画布上重排示例长图的三段，素材栏和导出流程始终只处理用户的照片。
function drawExample(ctx: Context2D, image: WechatMiniprogram.Image, state: CollageState): void {
  const auto = TEMPLATES.find(({ id }) => id === 'auto')!
  const sheet = layout(auto, 3, { ...state, caption: !!state.caption.trim() })
  const stripHeight = image.height / 3
  const panels = [1, 0, 2]
  for (const [index, cell] of sheet.cells.entries()) {
    const panel = panels[index]
    // 裁去海岸三联图的白色分隔线，按照片焦点居中裁切。
    const scale = Math.max(cell.w / image.width, cell.h / (stripHeight - 6))
    const width = cell.w / scale
    const height = cell.h / scale
    const left = Math.max(0, image.width * 0.38 - width / 2)
    const top = panel * stripHeight + (stripHeight - height) / 2
    ctx.drawImage(image, left, top, width, height, cell.x, cell.y, cell.w, cell.h)
  }
}

export function drawPreview(
  canvas: WechatMiniprogram.Canvas, sheet: Layout, state: CollageState,
  imageFor: (id: string) => WechatMiniprogram.Image | undefined,
  example?: WechatMiniprogram.Image,
): void {
  const scale = PREVIEW_LONG_EDGE / Math.max(sheet.width, sheet.height)
  const width = Math.round(sheet.width * scale)
  const height = Math.round(sheet.height * scale)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext('2d')
  // 沿用导出的格子坐标，只降低预览画布的像素尺寸。
  ctx.setTransform(width / sheet.width, 0, 0, height / sheet.height, 0, 0)
  ctx.imageSmoothingEnabled = true
  drawPaper(ctx, sheet, state)
  if (example && !state.photos.length && state.templateId === 'auto') {
    drawExample(ctx, example, state)
    return
  }

  for (const [i, cell] of sheet.cells.entries()) {
    const frame = state.slots[i]
    const image = frame ? imageFor(frame.photoId) : undefined
    if (frame && image) {
      // 缩略图的像素已经转正，取景仍用原图转正后的尺寸。
      drawCell(ctx, cell, frame, { width: frame.w, height: frame.h, orientation: 'up' }, image)
    } else {
      traceCell(ctx, cell)
      ctx.fillStyle = BLANKS[i % BLANKS.length]
      ctx.fill()
      const { points } = cell
      // 三角格的包围盒中心可能落在照片外，题标使用顶点均值。
      const [x, y] = points
        ? points.reduce(([cx, cy], [px, py]) => [cx + px / points.length, cy + py / points.length], [0, 0])
        : [cell.x + cell.w / 2, cell.y + cell.h / 2]
      ctx.fillStyle = '#6F6373'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `${sheet.unit * 0.055}px sans-serif`
      ctx.fillText(frame ? '…' : '+', x, y)
    }
    if (i === state.selected) {
      traceCell(ctx, cell)
      ctx.strokeStyle = MARK
      ctx.lineWidth = sheet.unit * 0.008
      ctx.stroke()
    }
  }
  if (sheet.cross) {
    ctx.beginPath()
    ctx.arc(sheet.cross.x, sheet.cross.y, sheet.unit * 0.012, 0, 2 * Math.PI)
    ctx.fillStyle = MARK
    ctx.fill()
    ctx.strokeStyle = '#FFFFFF'
    ctx.lineWidth = sheet.unit * 0.004
    ctx.stroke()
  }
}

export function makePreviewPhoto(
  photo: CollagePhoto, isCurrent: () => boolean,
): Promise<string | undefined> {
  const scale = Math.min(1, PREVIEW_LONG_EDGE / Math.max(photo.w, photo.h))
  const width = Math.max(1, Math.round(photo.w * scale))
  const height = Math.max(1, Math.round(photo.h * scale))
  return withWorkCanvas(width, height, async (canvas) => {
    try {
      if (!isCurrent()) return
      const image = await loadImage(canvas, photo.path)
      if (!isCurrent()) return
      const ctx = canvas.getContext('2d')
      ctx.scale(width / photo.w, height / photo.h)
      drawOriented(ctx, image, photo)
      return (await encodeCanvas(canvas, 'png')).path
    } finally {
      canvas.width = 1
      canvas.height = 1
    }
  })
}

export function cellAt(sheet: Layout, x: number, y: number): number {
  return sheet.cells.findIndex((cell) => {
    if (x < cell.x || x > cell.x + cell.w || y < cell.y || y > cell.y + cell.h) return false
    if (!cell.points) return true
    // 斜切和 X 模板使用凸多边形。落在所有边的内侧才算点中该格。
    const points = cell.points
    return points.every(([ax, ay], index) => {
      const [bx, by] = points[(index + 1) % points.length]
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0
    })
  })
}
