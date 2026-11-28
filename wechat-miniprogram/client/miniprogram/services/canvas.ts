export function createCanvas(w: number, h: number): WechatMiniprogram.OffscreenCanvas {
  // wx.createOffscreenCanvas 的对象参数和离屏 2D 支持从基础库 2.16.1 起提供，本项目最低为 3.0.0。
  // https://developers.weixin.qq.com/miniprogram/dev/api/canvas/wx.createOffscreenCanvas.html
  return wx.createOffscreenCanvas({ type: '2d', width: w, height: h })
}

export function loadImage(canvas: WechatMiniprogram.OffscreenCanvas, path: string): Promise<WechatMiniprogram.Image> {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('无法读取这张图片，请重新选择。'))
    image.src = path
  })
}

export async function encodeCanvas(
  canvas: WechatMiniprogram.OffscreenCanvas, format: 'jpg' | 'png', quality?: number,
): Promise<{ path: string; size: number }> {
  // 官方文档的 canvas 参数说明只列出 <canvas type="2d"> 组件实例（组件 2D 接口要求基础库 2.9.0）。
  // https://developers.weixin.qq.com/miniprogram/dev/api/canvas/wx.canvasToTempFilePath.html
  // 此处先复用原生编码直接传入离屏实例，兼容性待补 AppID 后实测。若需隐藏节点，在此处复制画布后导出。
  const { width, height } = canvas
  const path = await new Promise<string>((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas,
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
    })
  })
  const size = await new Promise<number>((resolve, reject) => {
    wx.getFileSystemManager().getFileInfo({
      filePath: path,
      success: ({ size }) => resolve(size),
      fail: () => reject(new Error('无法读取生成图片的大小，请重新生成。')),
    })
  })
  return { path, size }
}
