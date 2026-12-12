import { orientationTransform, orientedSize } from '../core/orientation'
import { rotationMatrix, type PdfImage, type PdfPageLayout } from '../core/pdf-compose'
import { encodeCanvas, loadImage, withWorkCanvas } from './canvas'
import type { ChosenImage } from './media'
import { releaseTempFile } from './temp-files'

export interface BookImage extends PdfImage { source: ChosenImage }

async function redraw(item: BookImage, width: number, height: number, quality: number): Promise<string> {
  return withWorkCanvas(width, height, async (canvas) => {
    const { source, rotation } = item
    const image = await loadImage(canvas, source.path)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, width, height)
    const swapped = rotation === 90 || rotation === 270
    ctx.scale(width / (swapped ? item.height : item.width), height / (swapped ? item.width : item.height))
    ctx.transform(...rotationMatrix(item.width, item.height, rotation))
    ctx.transform(...orientationTransform(source.orientation, source.width, source.height))
    ctx.drawImage(image, 0, 0, source.width, source.height)
    return (await encodeCanvas(canvas, 'jpg', quality)).path
  })
}

export function thumbnail(source: ChosenImage): Promise<string> {
  const { width, height } = orientedSize(source.width, source.height, source.orientation)
  const scale = Math.min(1, 600 / Math.max(width, height))
  return redraw({ source, width, height, rotation: 0 },
    Math.max(1, Math.round(scale * width)), Math.max(1, Math.round(scale * height)), 0.8)
}

export async function encodePdfPage(item: BookImage, plan: PdfPageLayout): Promise<Uint8Array> {
  const filePath = await redraw(item, plan.pixelWidth, plan.pixelHeight, 0.9)
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      wx.getFileSystemManager().readFile({
        filePath,
        success: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)),
        fail: () => reject(new Error('无法读取生成的图片，请重新生成。')),
      })
    })
  } finally {
    releaseTempFile(filePath)
  }
}

let serial = 0

export async function writePdfFile(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const filePath = `${wx.env.USER_DATA_PATH}/dise-${Date.now()}-${++serial}.pdf`
  try {
    await new Promise<void>((resolve, reject) => {
      wx.getFileSystemManager().writeFile({
        filePath, data: bytes.buffer,
        success: () => resolve(),
        fail: () => reject(new Error('无法写入 PDF，请检查手机剩余空间后重试。')),
      })
    })
    return filePath
  } catch (error) {
    releaseTempFile(filePath)
    throw error
  }
}

export function openPdf(filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    wx.openDocument({
      filePath, fileType: 'pdf', showMenu: true,
      success: () => resolve(),
      fail: () => reject(new Error('无法打开 PDF，请重试。')),
    })
  })
}
