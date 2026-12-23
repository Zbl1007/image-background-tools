import { pdfStore } from '../miniprogram/pages/pdf/store'
import * as api from '../miniprogram/services/pdf-api'

vi.mock('../miniprogram/services/pdf-api', () => ({
  downloadPdfThumbnail: vi.fn(async () => 'small-5.jpg'),
  deletePdfJob: vi.fn(async () => {}),
  deletePdfFile: vi.fn(async () => {}),
}))

interface PdfPage {
  data: Record<string, unknown>
  onLoad(): void
  onShow(): void
  onCanvasReady(): void
  setDirection(event: { currentTarget: { dataset: { value: string } } }): void
  changePaper(event: { currentTarget: { dataset: { value: string } } }): void
  toggleSettings(): void
  onUnload(): void
}

test('shows sizes for completed pages, observes visible thumbnails and safely revisits settings', async () => {
  const register = vi.fn<(page: PdfPage) => void>()
  const observe = vi.fn<(selector: string, onChange: (entry: object) => void) => void>()
  const disconnect = vi.fn()
  vi.stubGlobal('Page', register)
  vi.stubGlobal('wx', {
    createIntersectionObserver: () => ({ relativeToViewport: () => ({ observe }), disconnect }),
    getFileSystemManager: () => ({ unlink: vi.fn() }),
  })
  await import('../miniprogram/pages/pdf/index')
  const page = Object.assign(register.mock.calls[0][0], {
    setData(this: PdfPage, patch: object, done?: () => void) {
      Object.assign(this.data, patch)
      done?.()
    },
  })
  pdfStore.state = {
    ...pdfStore.state,
    file: { id: 'f1', name: '海岸.pdf', pageCount: 6, encrypted: false },
    format: 'jpeg',
    job: { id: 'j1', status: 'cancelled', done: 2, total: 3 },
    results: [
      { page: 3, width: 400, height: 600, bytes: 125_000 },
      { page: 5, width: 1200, height: 900, bytes: 1_250_000 },
    ],
  }
  try {
    page.onLoad()
    page.onShow()
    page.onCanvasReady()
    expect(page.data).toMatchObject({
      showResults: true, totalSize: '1.38 MB', formatLabel: 'JPG', pageSizes: ['125.0 KB', '1.25 MB'],
    })
    expect(observe).toHaveBeenCalledExactlyOnceWith('.pdf-thumbnail', expect.any(Function))
    const onChange = observe.mock.calls[0][1]
    onChange({ dataset: { page: '3' }, intersectionRatio: 0 })
    onChange({ dataset: { page: '5' }, intersectionRatio: 1 })
    await vi.waitFor(() => expect(pdfStore.state.results[1].localPath).toBe('small-5.jpg'))
    expect(api.downloadPdfThumbnail).toHaveBeenCalledExactlyOnceWith('j1', 5)

    page.toggleSettings()
    expect(page.data.showResults).toBe(false)
    expect(disconnect).toHaveBeenCalledTimes(1)
    page.toggleSettings()
    expect(page.data.showResults).toBe(true)
    page.setDirection({ currentTarget: { dataset: { value: 'compose' } } })
    expect(page.data.composing).toBe(true)
    expect(disconnect).toHaveBeenCalledTimes(2)
    page.changePaper({ currentTarget: { dataset: { value: 'landscape' } } })
    page.setDirection({ currentTarget: { dataset: { value: 'extract' } } })
    expect(page.data).toMatchObject({ composing: false, showResults: true, book: { paper: 'landscape' } })
    expect(observe).toHaveBeenCalledTimes(3)
    expect(api.deletePdfJob).not.toHaveBeenCalled()
    expect(api.deletePdfFile).not.toHaveBeenCalled()
    expect(pdfStore.state.results[1].localPath).toBe('small-5.jpg')
  } finally {
    page.onUnload()
    vi.unstubAllGlobals()
  }
})
