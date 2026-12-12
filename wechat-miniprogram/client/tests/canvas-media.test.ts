let canvasService: typeof import('../miniprogram/services/canvas')

beforeEach(async () => {
  vi.resetModules()
  canvasService = await import('../miniprogram/services/canvas')
})

afterEach(() => vi.unstubAllGlobals())

function mockCanvas(): WechatMiniprogram.Canvas {
  return { width: 1, height: 1 } as WechatMiniprogram.Canvas
}

function gate() {
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  return { pending, release }
}

test('createCanvas explains when the page has no registered work canvas', () => {
  expect(() => canvasService.createCanvas(100, 200)).toThrow('页面缺少 work-canvas 组件')
})

test('unregistering an old component leaves the current work canvas registered', () => {
  const oldNode = mockCanvas()
  const currentNode = mockCanvas()
  canvasService.registerWorkCanvas(oldNode)
  canvasService.registerWorkCanvas(currentNode)
  canvasService.unregisterWorkCanvas(oldNode)

  expect(canvasService.createCanvas(100, 200)).toBe(currentNode)
  expect([currentNode.width, currentNode.height]).toEqual([100, 200])
  canvasService.unregisterWorkCanvas(currentNode)
  expect(() => canvasService.createCanvas(100, 200)).toThrow('页面缺少 work-canvas 组件')
})

test('concurrent work keeps the node and dimensions until the first callback completes', async () => {
  const canvas = mockCanvas()
  canvasService.registerWorkCanvas(canvas)
  const firstGate = gate()
  const first = canvasService.withWorkCanvas(100, 200, async (node) => {
    expect(node).toBe(canvas)
    expect([node.width, node.height]).toEqual([100, 200])
    await firstGate.pending
    expect([node.width, node.height]).toEqual([100, 200])
    return 'first'
  })
  const drawSecond = vi.fn((node: WechatMiniprogram.Canvas) => {
    expect(node).toBe(canvas)
    expect([node.width, node.height]).toEqual([300, 400])
    return 'second'
  })
  const second = canvasService.withWorkCanvas(300, 400, drawSecond)

  await Promise.resolve()
  expect(drawSecond).not.toHaveBeenCalled()
  firstGate.release()
  await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second'])
  expect(drawSecond).toHaveBeenCalledTimes(1)
})

test('a failed draw releases the work canvas for the next queued callback', async () => {
  canvasService.registerWorkCanvas(mockCanvas())
  const first = canvasService.withWorkCanvas(100, 200, async () => { throw new Error('draw failed') })
  const second = canvasService.withWorkCanvas(300, 400, (node) => node.width)

  await expect(first).rejects.toThrow('draw failed')
  await expect(second).resolves.toBe(300)
})

test('queued work cannot switch to another page’s canvas', async () => {
  const canvas = mockCanvas()
  canvasService.registerWorkCanvas(canvas)
  const firstGate = gate()
  const first = canvasService.withWorkCanvas(100, 200, () => firstGate.pending)
  const draw = vi.fn()
  const queued = canvasService.withWorkCanvas(300, 400, draw)
  await Promise.resolve()

  canvasService.unregisterWorkCanvas(canvas)
  const nextCanvas = mockCanvas()
  canvasService.registerWorkCanvas(nextCanvas)
  firstGate.release()

  await first
  await expect(queued).rejects.toThrow('页面缺少 work-canvas 组件')
  expect(draw).not.toHaveBeenCalled()
  expect([nextCanvas.width, nextCanvas.height]).toEqual([1, 1])
})

test('encodeCanvas exports the registered component node at the requested size and reports file bytes', async () => {
  const canvas = mockCanvas()
  canvasService.registerWorkCanvas(canvas)
  const canvasToTempFilePath = vi.fn(({ success }: WechatMiniprogram.CanvasToTempFilePathOption) => {
    success?.({ tempFilePath: 'result.png', errMsg: 'canvasToTempFilePath:ok' })
  })
  const getFileInfo = vi.fn(({ success }: WechatMiniprogram.GetFileInfoOption) => {
    success?.({ size: 12345, digest: '', errMsg: 'getFileInfo:ok' })
  })
  vi.stubGlobal('wx', { canvasToTempFilePath, getFileSystemManager: () => ({ getFileInfo }) })

  const result = canvasService.withWorkCanvas(301, 411, (node) => canvasService.encodeCanvas(node, 'png'))
  await expect(result).resolves.toEqual({ path: 'result.png', size: 12345 })
  expect(canvasToTempFilePath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    fileType: 'png', width: 301, height: 411, destWidth: 301, destHeight: 411,
  }), undefined)
  expect(canvasToTempFilePath.mock.calls[0][0].canvas).toBe(canvas)
  expect(getFileInfo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'result.png' }))
})

test('encodeCanvas removes the new temp file if its size cannot be read', async () => {
  const canvas = mockCanvas()
  canvasService.registerWorkCanvas(canvas)
  const unlink = vi.fn()
  vi.stubGlobal('wx', {
    canvasToTempFilePath: ({ success }: WechatMiniprogram.CanvasToTempFilePathOption) => {
      success?.({ tempFilePath: 'wxfile://unreadable.png', errMsg: 'canvasToTempFilePath:ok' })
    },
    getFileSystemManager: () => ({
      getFileInfo: ({ fail }: WechatMiniprogram.GetFileInfoOption) => {
        fail?.({ errCode: 1300005, errMsg: 'getFileInfo:fail Input/output error' })
      },
      unlink,
    }),
  })
  await expect(canvasService.encodeCanvas(canvas, 'png')).rejects.toThrow('无法读取生成图片的大小，请重新生成。')
  expect(unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath: 'wxfile://unreadable.png' }))
})

test('work-canvas signals after registering its scoped node and unregisters on hide and detach', async () => {
  const defineComponent = vi.fn<(o: {
    lifetimes: Record<'attached' | 'ready' | 'detached', () => void>
    pageLifetimes: Record<'show' | 'hide', () => void>
  }) => void>()
  vi.stubGlobal('Component', defineComponent)
  await import('../miniprogram/components/work-canvas/index')
  const { lifetimes, pageLifetimes } = defineComponent.mock.calls[0][0]

  const canvas = mockCanvas()
  const exec = vi.fn()
  let reportNode!: (result: { node: WechatMiniprogram.Canvas }) => void
  const fields = vi.fn((_fields: { node: boolean }, callback: typeof reportNode) => {
    reportNode = callback
    return { exec }
  })
  const select = vi.fn(() => ({ fields }))
  const triggerEvent = vi.fn(() => {
    expect(canvasService.createCanvas(100, 200)).toBe(canvas)
  })
  const instance = { createSelectorQuery: () => ({ select }), triggerEvent }

  lifetimes.attached.call(instance)
  lifetimes.ready.call(instance)
  expect(fields).toHaveBeenCalledExactlyOnceWith({ node: true }, expect.any(Function))
  expect(exec).toHaveBeenCalledTimes(1)
  reportNode({ node: canvas })
  expect(canvasService.createCanvas(100, 200)).toBe(canvas)
  expect(triggerEvent).toHaveBeenCalledExactlyOnceWith('canvasready')
  const canvasToTempFilePath = vi.fn(({ fail }: WechatMiniprogram.CanvasToTempFilePathOption) => {
    fail?.({ errMsg: 'canvasToTempFilePath:fail' })
  })
  vi.stubGlobal('wx', { canvasToTempFilePath })
  await expect(canvasService.encodeCanvas(canvas, 'png')).rejects.toThrow('无法生成图片，请重试。')
  expect(canvasToTempFilePath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fileType: 'png' }), instance)
  expect(canvasToTempFilePath.mock.calls[0][0].canvas).toBe(canvas)

  pageLifetimes.hide.call(instance)
  expect(() => canvasService.createCanvas(100, 200)).toThrow('页面缺少 work-canvas 组件')
  pageLifetimes.show.call(instance)
  expect(canvasService.createCanvas(100, 200)).toBe(canvas)

  lifetimes.detached.call(instance)
  reportNode({ node: canvas })
  expect(() => canvasService.createCanvas(100, 200)).toThrow('页面缺少 work-canvas 组件')
  expect(triggerEvent.mock.calls).toEqual([['canvasready'], ['canvasready']])
})

test('prepares a rotated upload at the exact target dimensions and JPEG quality', async () => {
  const ctx = { scale: vi.fn(), transform: vi.fn(), drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' }
  const image = {
    onload: () => {},
    set src(_path: string) { this.onload() },
  }
  const canvas = Object.assign(mockCanvas(), { getContext: () => ctx, createImage: () => image })
  canvasService.registerWorkCanvas(canvas)
  const canvasToTempFilePath = vi.fn(({ success }: WechatMiniprogram.CanvasToTempFilePathOption) => {
    success?.({ tempFilePath: 'upload.jpg', errMsg: 'canvasToTempFilePath:ok' })
  })
  const getFileInfo = vi.fn(({ success }: WechatMiniprogram.GetFileInfoOption) => {
    success?.({ size: 32100, digest: '', errMsg: 'getFileInfo:ok' })
  })
  vi.stubGlobal('wx', { canvasToTempFilePath, getFileSystemManager: () => ({ getFileInfo }) })
  const { prepareUpload } = await import('../miniprogram/services/media')

  const firstGate = gate()
  const first = canvasService.withWorkCanvas(100, 200, () => firstGate.pending)
  const upload = prepareUpload({ path: 'phone.jpg', width: 4000, height: 2000, orientation: 'right' })
  await Promise.resolve()
  expect(ctx.drawImage).not.toHaveBeenCalled()
  expect([canvas.width, canvas.height]).toEqual([100, 200])
  firstGate.release()
  await first
  await expect(upload).resolves.toEqual({ path: 'upload.jpg', width: 1024, height: 2048 })
  expect(ctx.scale).toHaveBeenCalledExactlyOnceWith(0.512, 0.512)
  expect(ctx.transform).toHaveBeenCalledExactlyOnceWith(0, 1, -1, 0, 2000, 0)
  expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(image, 0, 0, 4000, 2000)
  expect(canvasToTempFilePath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    fileType: 'jpg', quality: 0.92, width: 1024, height: 2048, destWidth: 1024, destHeight: 2048,
  }), undefined)
  expect(canvasToTempFilePath.mock.calls[0][0].canvas).toBe(canvas)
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

test('releases the picker files when a selection fails metadata inspection', async () => {
  const unlink = vi.fn()
  vi.stubGlobal('wx', {
    chooseMedia: ({ success }: WechatMiniprogram.ChooseMediaOption) => success?.({
      tempFiles: ['one.jpg', 'broken.jpg'].map(tempFilePath => ({ tempFilePath } as WechatMiniprogram.MediaFile)),
      type: 'image', errMsg: 'ok',
    }),
    getImageInfo: ({ fail }: WechatMiniprogram.GetImageInfoOption) => fail?.({ errMsg: 'invalid image' }),
    getFileSystemManager: () => ({ unlink }),
  })
  const { chooseImages } = await import('../miniprogram/services/media')
  await expect(chooseImages(2, ['album'])).rejects.toThrow('无法读取')
  expect(unlink.mock.calls.map(([options]) => options.filePath)).toEqual(['one.jpg', 'broken.jpg'])
})
