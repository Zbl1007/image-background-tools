import { encodeCanvas, loadImage, withWorkCanvas } from './canvas'
import type { PdfImageInfo } from './pdf-api'

const THUMBNAIL_EDGE = 360

export async function makeThumbnail(path: string, image: PdfImageInfo): Promise<string> {
  const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  return withWorkCanvas(width, height, async (canvas) => {
    const source = await loadImage(canvas, path)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(source, 0, 0, width, height)
    return (await encodeCanvas(canvas, 'jpg', 0.8)).path
  })
}

export function observeThumbnails(
  page: WechatMiniprogram.Page.TrivialInstance,
  onIntersection: (page: number, visible: boolean) => void,
): WechatMiniprogram.IntersectionObserver {
  const options = { observeAll: true }
  const observer: WechatMiniprogram.IntersectionObserver = typeof page.createIntersectionObserver === 'function'
    ? page.createIntersectionObserver(options)
    : wx.createIntersectionObserver(page, options)
  observer.relativeToViewport().observe('.pdf-thumbnail', ({ dataset, intersectionRatio }) => {
    onIntersection(Number(dataset.page), intersectionRatio > 0)
  })
  return observer
}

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

export function shareImageFile(path: string, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    wx.shareFileMessage({
      filePath: path,
      fileName: name,
      success: () => resolve(),
      fail: ({ errMsg }) => {
        if (/\bcancel\b/i.test(errMsg)) resolve()
        else reject(new Error('无法转发长图，请重试。'))
      },
    })
  })
}
