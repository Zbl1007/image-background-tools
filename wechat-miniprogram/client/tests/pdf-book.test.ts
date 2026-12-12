import { PdfBook } from '../miniprogram/pages/pdf/book'
import { encodePdfPage, writePdfFile } from '../miniprogram/services/pdf-book'
import { shareImageFile } from '../miniprogram/services/pdf-images'
import { pdfPageLayout } from '../miniprogram/core/pdf-compose'
import type { ChosenImage } from '../miniprogram/services/media'
import * as canvas from '../miniprogram/services/canvas'

vi.mock('../miniprogram/services/canvas', () => ({
  withWorkCanvas: vi.fn(), loadImage: vi.fn(), encodeCanvas: vi.fn(),
}))

afterEach(() => vi.unstubAllGlobals())

const source: ChosenImage = { path: 'portrait.jpg', orientation: 'right', width: 800, height: 400 }
const second: ChosenImage = { path: 'next.png', orientation: 'up', width: 1200, height: 900 }

function setup() {
  const media = {
    chooseImages: vi.fn().mockResolvedValueOnce([source]).mockResolvedValueOnce([second]),
    thumbnail: vi.fn(async (image: ChosenImage) => `small-${image.path}`),
    encodePdfPage: vi.fn(async () => new Uint8Array([255, 216, 255, 217])),
    writePdfFile: vi.fn(async () => 'user/current.pdf'),
    openPdf: vi.fn(async () => {}),
    shareImageFile: vi.fn(async () => {}),
    releaseTempFile: vi.fn(),
  }
  const book = new PdfBook(vi.fn(), media)
  return { book, media }
}

test('appends, rotates, reorders, previews and exports the same upright pages', async () => {
  const { book, media } = setup()
  await book.add()
  await book.add()
  expect(media.chooseImages.mock.calls).toEqual([[20, ['album']], [19, ['album']]])
  expect(book.state.items[0]).toMatchObject({ width: 400, height: 800, rotation: 0 })
  book.select(0)
  book.rotate()
  book.move(1)
  book.setPaper('image')
  expect(book.state.active).toBe(1)
  expect(book.state.preview).toMatchObject({ paperWidth: 580, paperHeight: 290, rotation: 90 })
  const pending = book.generate()
  await book.generate()
  book.remove()
  await pending
  expect(media.encodePdfPage).toHaveBeenCalledTimes(2)
  expect(media.encodePdfPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ source: second }), expect.objectContaining({ pixelWidth: 1200, pixelHeight: 900 }))
  expect(media.encodePdfPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ source, rotation: 90 }), expect.objectContaining({ pixelWidth: 800, pixelHeight: 400 }))
  expect(media.writePdfFile).toHaveBeenCalledTimes(1)
  expect(book.state.result).toMatchObject({ path: 'user/current.pdf' })
  await book.open()
  await book.share()
  expect(media.openPdf).toHaveBeenCalledExactlyOnceWith('user/current.pdf')
  expect(media.shareImageFile).toHaveBeenCalledExactlyOnceWith('user/current.pdf', '图片合并.pdf')
  book.remove()
  expect(media.releaseTempFile).toHaveBeenCalledWith('user/current.pdf')
  expect(media.releaseTempFile).toHaveBeenCalledWith('small-portrait.jpg')
  expect(book.state.result).toBeNull()
  expect(book.state.items).toHaveLength(1)
  book.clear()
  expect(media.releaseTempFile).toHaveBeenCalledWith('small-next.png')
  expect(media.releaseTempFile).toHaveBeenCalledWith('next.png')
})

test('retains an editable list on failure and delays cleanup until sharing returns', async () => {
  const { book, media } = setup()
  await book.add()
  media.writePdfFile.mockRejectedValueOnce(new Error('本地空间不足'))
  await book.generate()
  expect(book.state).toMatchObject({ error: '本地空间不足', result: null, busy: false })
  expect(book.state.items).toHaveLength(1)
  await book.generate()
  let finish!: () => void
  media.shareImageFile.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  const pending = book.share()
  book.dispose()
  expect(media.releaseTempFile).not.toHaveBeenCalledWith('user/current.pdf')
  finish()
  await pending
  expect(media.releaseTempFile).toHaveBeenCalledWith('user/current.pdf')
})

test.each(['append', 'move', 'rotate', 'paper', 'clear'])('invalidates the generated file only after an edit (%s)', async action => {
  const { book, media } = setup()
  await book.add()
  if (action !== 'append') await book.add()
  await book.generate()
  book.select(0)
  book.setPaper('portrait')
  expect(book.state.result?.path).toBe('user/current.pdf')
  expect(media.releaseTempFile).not.toHaveBeenCalled()
  if (action === 'append') await book.add()
  if (action === 'move') book.move(1)
  if (action === 'rotate') book.rotate()
  if (action === 'paper') book.setPaper('landscape')
  if (action === 'clear') book.clear()
  expect(book.state.result).toBeNull()
  expect(media.releaseTempFile).toHaveBeenCalledWith('user/current.pdf')
})

test('unloads during a pending document write without leaving private files behind', async () => {
  const { book, media } = setup()
  await book.add()
  let finish!: (path: string) => void
  media.writePdfFile.mockImplementation(() => new Promise<string>(resolve => { finish = resolve }))
  const pending = book.generate()
  await vi.waitFor(() => expect(media.writePdfFile).toHaveBeenCalledOnce())
  book.dispose()
  finish('user/late.pdf')
  await pending
  expect(book.state.items).toEqual([])
  expect(book.state.result).toBeNull()
  expect(media.releaseTempFile.mock.calls).toEqual([['portrait.jpg'], ['small-portrait.jpg'], ['user/late.pdf']])
})

test('native file forwarding keeps the filename, treats cancellation as dismissal and exposes failures', async () => {
  const shareFileMessage = vi.fn()
    .mockImplementationOnce(({ fail }) => fail({ errMsg: 'shareFileMessage:fail cancel' }))
    .mockImplementationOnce(({ fail }) => fail({ errMsg: 'shareFileMessage:fail' }))
  vi.stubGlobal('wx', { shareFileMessage })
  await expect(shareImageFile('user/a.pdf', '图片合并.pdf')).resolves.toBeUndefined()
  expect(shareFileMessage).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'user/a.pdf', fileName: '图片合并.pdf' }))
  await expect(shareImageFile('temp/1.png', 'PDF 第 1 页.png')).rejects.toThrow('无法转发文件，请重试。')
})

test('applies EXIF before user rotation, fills white, encodes at 90% and releases the temporary JPEG', async () => {
  const ctx = { transform: vi.fn(), scale: vi.fn(), drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' }
  const node = { getContext: () => ctx } as unknown as WechatMiniprogram.Canvas
  vi.mocked(canvas.withWorkCanvas).mockImplementation(async (_, __, draw) => draw(node))
  vi.mocked(canvas.loadImage).mockResolvedValue({} as WechatMiniprogram.Image)
  vi.mocked(canvas.encodeCanvas).mockResolvedValue({ path: 'page-temp.jpg', size: 2 })
  const unlink = vi.fn()
  vi.stubGlobal('wx', { getFileSystemManager: () => ({
    readFile: ({ success }: { success: (data: object) => void }) => success({ data: new Uint8Array([255, 216]).buffer }),
    unlink,
  }) })
  const plan = pdfPageLayout(400, 800, 'portrait', 90)
  const result = await encodePdfPage({ width: 400, height: 800, rotation: 90, source }, plan)
  expect(canvas.withWorkCanvas).toHaveBeenCalledWith(800, 400, expect.any(Function))
  expect(ctx.fillStyle).toBe('#FFFFFF')
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 800, 400)
  expect(ctx.transform.mock.calls).toEqual([[0, 1, -1, 0, 800, 0], [0, 1, -1, 0, 400, 0]])
  expect(ctx.drawImage).toHaveBeenCalledWith({}, 0, 0, 800, 400)
  expect(canvas.encodeCanvas).toHaveBeenCalledWith(node, 'jpg', 0.9)
  expect(result).toEqual(new Uint8Array([255, 216]))
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'page-temp.jpg' }))
})

test('failed local PDF writes remove the partial private document', async () => {
  const unlink = vi.fn()
  vi.stubGlobal('wx', { env: { USER_DATA_PATH: 'private' }, getFileSystemManager: () => ({
    writeFile: ({ fail }: { fail: () => void }) => fail(), unlink,
  }) })
  await expect(writePdfFile(new Uint8Array([1]))).rejects.toThrow('空间')
  expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: expect.stringMatching(/^private\/.+\.pdf$/) }))
})
