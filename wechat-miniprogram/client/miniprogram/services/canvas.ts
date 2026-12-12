import { releaseTempFile } from './temp-files'

const MISSING_WORK_CANVAS = '页面缺少 work-canvas 组件'

let workCanvas: {
  node: WechatMiniprogram.Canvas
  component?: WechatMiniprogram.Component.TrivialInstance
} | undefined
let canvasQueue = Promise.resolve()

export function selectPageNode(page: WechatMiniprogram.Page.TrivialInstance, selector: string): WechatMiniprogram.NodesRef {
  return wx.createSelectorQuery().in(page).select(selector)
}

export function registerWorkCanvas(
  node: WechatMiniprogram.Canvas, component?: WechatMiniprogram.Component.TrivialInstance,
): void {
  workCanvas = { node, component }
}

export function unregisterWorkCanvas(node: WechatMiniprogram.Canvas): void {
  if (workCanvas?.node === node) workCanvas = undefined
}

export function createCanvas(w: number, h: number): WechatMiniprogram.Canvas {
  const node = workCanvas?.node
  if (!node) throw new Error(MISSING_WORK_CANVAS)
  node.width = w
  node.height = h
  return node
}

export function withWorkCanvas<T>(
  w: number, h: number, fn: (node: WechatMiniprogram.Canvas) => T | Promise<T>,
): Promise<T> {
  const node = workCanvas?.node
  const job = canvasQueue.then(() => {
    // A queued draw belongs to the page that requested it.
    if (node !== workCanvas?.node) throw new Error(MISSING_WORK_CANVAS)
    return fn(createCanvas(w, h))
  })
  canvasQueue = job.then(() => undefined, () => undefined)
  return job
}

export function loadImage(canvas: WechatMiniprogram.Canvas, path: string): Promise<WechatMiniprogram.Image> {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('无法读取这张图片，请重新选择。'))
    image.src = path
  })
}

export async function encodeCanvas(
  node: WechatMiniprogram.Canvas, format: 'jpg' | 'png', quality?: number,
): Promise<{ path: string; size: number }> {
  // miniprogram-api-typings 5.3.1 对 CanvasToTempFilePathOption.canvas 的原文
  // 「画布标识，传入 canvas 组件实例 （canvas type="2d" 时使用该属性）。」
  // 组件 2D 接口要求基础库 2.9.0。本项目最低版本为 3.0.0。
  // https://developers.weixin.qq.com/miniprogram/dev/api/canvas/wx.canvasToTempFilePath.html
  const registration = workCanvas
  if (registration?.node !== node) throw new Error(MISSING_WORK_CANVAS)
  const { width, height } = node
  const path = await new Promise<string>((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas: node,
      x: 0,
      y: 0,
      width,
      height,
      destWidth: width,
      destHeight: height,
      fileType: format,
      quality: format === 'jpg' ? quality : undefined,
      success: ({ tempFilePath }) => resolve(tempFilePath),
      fail: () => reject(new Error('无法生成图片，请重试。')),
    }, registration.component)
  })
  const size = await new Promise<number>((resolve, reject) => {
    wx.getFileSystemManager().getFileInfo({
      filePath: path,
      success: ({ size }) => resolve(size),
      fail: () => reject(new Error('无法读取生成图片的大小，请重新生成。')),
    })
  }).catch(error => {
    releaseTempFile(path)
    throw error
  })
  return { path, size }
}
