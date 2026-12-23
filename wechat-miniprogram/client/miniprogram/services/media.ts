import { orientationTransform, orientedSize, type Orientation } from '../core/orientation'
import { encodeCanvas, loadImage, withWorkCanvas } from './canvas'
import { releaseTempFile } from './temp-files'

export interface ChosenImage {
  path: string
  width: number
  height: number
  orientation: Orientation
}

const UPLOAD_MAX_SIDE = 2048
// wx.chooseMedia supports at most 20 files per selection on the project's base library.
const MAX_MEDIA_PER_SELECTION = 20

export function previewImage(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    wx.previewImage({
      urls: [path],
      current: path,
      success: () => resolve(),
      fail: () => reject(new Error('无法预览图片，请重试。')),
    })
  })
}

export function readImageInfo(path: string): Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult> {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src: path,
      success: resolve,
      fail: () => reject(new Error('无法读取这张图片，请重新选择。')),
    })
  })
}

export async function chooseImages(count: number, source: ('album' | 'camera')[]): Promise<ChosenImage[]> {
  if (count < 1) return []

  const files = await new Promise<WechatMiniprogram.MediaFile[]>((resolve, reject) => {
    wx.chooseMedia({
      count: Math.min(count, MAX_MEDIA_PER_SELECTION),
      sourceType: source,
      mediaType: ['image'],
      sizeType: ['original'],
      success: ({ tempFiles }) => resolve(tempFiles),
      fail: ({ errMsg }) => {
        if (errMsg.includes('cancel')) resolve([])
        else reject(new Error('无法选择照片，请检查权限后重试。'))
      },
    })
  })
  try {
    return await Promise.all(files.map(async ({ tempFilePath: path }) => {
      const { width, height, orientation } = await readImageInfo(path)
      return { path, width, height, orientation: orientation ?? 'up' }
    }))
  } catch (error) {
    for (const file of files) releaseTempFile(file.tempFilePath)
    throw error
  }
}

export async function prepareUpload(
  img: ChosenImage, maxSide = UPLOAD_MAX_SIDE,
): Promise<{ path: string; width: number; height: number }> {
  const oriented = orientedSize(img.width, img.height, img.orientation)
  const limit = Math.min(Math.floor(maxSide), UPLOAD_MAX_SIDE)
  const scale = Math.min(1, limit / Math.max(oriented.width, oriented.height))
  const width = Math.max(1, Math.round(oriented.width * scale))
  const height = Math.max(1, Math.round(oriented.height * scale))
  return withWorkCanvas(width, height, async (canvas) => {
    const image = await loadImage(canvas, img.path)
    const ctx = canvas.getContext('2d')

    // Match the server's white background when converting a transparent source to JPEG.
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, width, height)
    ctx.scale(width / oriented.width, height / oriented.height)
    ctx.transform(...orientationTransform(img.orientation, img.width, img.height))
    ctx.drawImage(image, 0, 0, img.width, img.height)

    const { path } = await encodeCanvas(canvas, 'jpg', 0.92)
    return { path, width, height }
  })
}

export function chooseOnePdf(): Promise<{ path: string; name: string; size: number }> {
  return new Promise((resolve, reject) => {
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['pdf'],
      success: ({ tempFiles }) => {
        const file = tempFiles[0]
        if (file) resolve({ path: file.path, name: file.name, size: file.size })
        else reject(new Error('请选择一个 PDF 文件。'))
      },
      fail: ({ errMsg }) => reject(new Error(errMsg.includes('cancel') ? errMsg : '无法选择 PDF，请从聊天记录中重新选择。')),
    })
  })
}
