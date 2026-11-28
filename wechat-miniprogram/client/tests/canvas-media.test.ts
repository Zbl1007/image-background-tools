afterEach(() => vi.unstubAllGlobals())

test('prepares a rotated upload at the exact target dimensions and JPEG quality', async () => {
  const ctx = { scale: vi.fn(), transform: vi.fn(), drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' }
  const image = {
    onload: () => {},
    set src(_path: string) { this.onload() },
  }
  const canvas = { width: 1024, height: 2048, getContext: () => ctx, createImage: () => image }
  const createOffscreenCanvas = vi.fn(() => canvas)
  const canvasToTempFilePath = vi.fn(({ success }: WechatMiniprogram.CanvasToTempFilePathOption) => {
    success?.({ tempFilePath: 'upload.jpg', errMsg: 'canvasToTempFilePath:ok' })
  })
  const getFileInfo = vi.fn(({ success }: WechatMiniprogram.GetFileInfoOption) => {
    success?.({ size: 32100, digest: '', errMsg: 'getFileInfo:ok' })
  })
  vi.stubGlobal('wx', { createOffscreenCanvas, canvasToTempFilePath, getFileSystemManager: () => ({ getFileInfo }) })
  const { prepareUpload } = await import('../miniprogram/services/media')

  await expect(prepareUpload({ path: 'phone.jpg', width: 4000, height: 2000, orientation: 'right' }))
    .resolves.toEqual({ path: 'upload.jpg', width: 1024, height: 2048 })
  expect(createOffscreenCanvas).toHaveBeenCalledExactlyOnceWith({ type: '2d', width: 1024, height: 2048 })
  expect(ctx.scale).toHaveBeenCalledExactlyOnceWith(0.512, 0.512)
  expect(ctx.transform).toHaveBeenCalledExactlyOnceWith(0, 1, -1, 0, 2000, 0)
  expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(image, 0, 0, 4000, 2000)
  expect(canvasToTempFilePath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    canvas, fileType: 'jpg', quality: 0.92, width: 1024, height: 2048, destWidth: 1024, destHeight: 2048,
  }))
  expect(getFileInfo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'upload.jpg' }))
})

test('selects PDFs from chat with the file type and pdf extension filter', async () => {
  const chooseMessageFile = vi.fn(({ success }: WechatMiniprogram.ChooseMessageFileOption) => {
    success?.({ tempFiles: [{ path: 'local.pdf', name: '文档.pdf', size: 32100, time: 0, type: 'file' }], errMsg: 'chooseMessageFile:ok' })
  })
  vi.stubGlobal('wx', { chooseMessageFile })
  const { chooseOnePdf } = await import('../miniprogram/services/media')

  await expect(chooseOnePdf()).resolves.toEqual({ path: 'local.pdf', name: '文档.pdf', size: 32100 })
  expect(chooseMessageFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ count: 1, type: 'file', extension: ['pdf'] }))
})
