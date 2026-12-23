import { orientedSize } from '../../core/orientation'
import { composePdf, MAX_PDF_IMAGES, pdfPageLayout, type PdfPaper } from '../../core/pdf-compose'
import { chooseImages } from '../../services/media'
import { encodePdfPage, openPdf, thumbnail, writePdfFile, type BookImage } from '../../services/pdf-book'
import { shareImageFile } from '../../services/pdf-images'
import { releaseTempFile } from '../../services/temp-files'

const media = { chooseImages, thumbnail, encodePdfPage, writePdfFile, openPdf, shareImageFile, releaseTempFile }
type BookPage = BookImage & { thumbnail: string }

function previewFor(item: BookPage, paper: PdfPaper) {
  const { width, height, rotation } = item
  const plan = pdfPageLayout(width, height, paper, rotation)
  const scale = 580 / Math.max(plan.paperHeight, plan.paperWidth)
  const imageScale = scale * plan.drawWidth / plan.imageWidth
  return {
    paperWidth: Math.max(1, Math.round(plan.paperWidth * scale)),
    paperHeight: Math.max(1, Math.round(plan.paperHeight * scale)),
    width: width * imageScale, height: height * imageScale, rotation, path: item.thumbnail,
  }
}

export interface PdfBookState {
  items: BookPage[]
  paper: PdfPaper
  active: number
  busy: boolean
  progress: string
  error: string
  result: { path: string; bytes: number } | null
  preview: ReturnType<typeof previewFor> | null
}

export class PdfBook {
  state: PdfBookState = {
    items: [], active: 0, paper: 'portrait', preview: null, result: null, busy: false, progress: '', error: '',
  }
  private disposed = false

  constructor(private readonly changed: (state: PdfBookState) => void, private readonly files = media) {}

  async add(): Promise<void> {
    const capacity = MAX_PDF_IMAGES - this.state.items.length
    if (!capacity) return
    await this.run('正在选择图片…', async () => {
      const sources = await this.files.chooseImages(capacity, ['album'])
      if (!sources.length) return
      const pages: BookPage[] = []
      try {
        if (sources.length > capacity) throw new Error('最多选择 20 张图片。')
        for (const source of sources) {
          if (this.disposed) return
          this.update({ progress: `正在读取第 ${pages.length + 1} / ${sources.length} 张` })
          const path = await this.files.thumbnail(source)
          const size = orientedSize(source.width, source.height, source.orientation)
          pages.push({ ...size, source, rotation: 0, thumbnail: path })
        }
        if (!this.disposed) this.edit([...this.state.items, ...pages], this.state.items.length)
      } finally {
        // Failed and interrupted imports can own paths that were never published.
        const retained = new Set(this.state.items.flatMap(item => [item.source.path, item.thumbnail]))
        for (const path of [...sources.map(source => source.path), ...pages.map(page => page.thumbnail)]) {
          if (!retained.has(path)) this.files.releaseTempFile(path)
        }
      }
    })
  }

  select(active: number): void {
    if (!this.state.busy && this.state.items[active]) this.update({ active })
  }

  move(step: number): void {
    const { items, active, busy } = this.state
    const target = active + step
    if (busy || !items[target]) return
    const next = [...items]
    next.splice(target, 0, ...next.splice(active, 1))
    this.edit(next, target)
  }

  rotate(): void {
    const { items, active, busy } = this.state
    if (busy || !items[active]) return
    const next = [...items]
    next[active] = { ...items[active], rotation: (items[active].rotation + 90) % 360 }
    this.edit(next, active)
  }

  remove(): void {
    const { items, active, busy } = this.state
    if (busy || !items[active]) return
    const next = items.filter((_, index) => index !== active)
    this.edit(next, Math.max(0, Math.min(active, next.length - 1)))
  }

  setPaper(paper: PdfPaper): void {
    const { items, active, busy } = this.state
    if (!busy && paper !== this.state.paper) this.edit(items, active, paper)
  }

  clear(): void {
    if (!this.state.busy) this.edit([], 0, 'portrait')
  }

  dispose(): void {
    this.disposed = true
    // Native open/share and page encoding may still be using these files.
    if (!this.state.busy) this.clear()
  }

  async generate(): Promise<void> {
    const { items, paper, result } = this.state
    if (!items.length || result) return
    await this.run('正在生成 PDF…', async () => {
      const bytes = await composePdf(items, paper, (item, plan, index) => {
        if (this.disposed) throw new Error('页面已关闭。')
        this.update({ progress: `正在生成第 ${index + 1} / ${items.length} 页` })
        return this.files.encodePdfPage(item, plan)
      })
      if (this.disposed) return
      const path = await this.files.writePdfFile(bytes)
      this.update({ result: { path, bytes: bytes.length } })
    })
  }

  async open(): Promise<void> {
    const { result } = this.state
    if (result) await this.run('正在打开 PDF…', () => this.files.openPdf(result.path))
  }

  async share(): Promise<void> {
    const { result } = this.state
    if (result) await this.run('正在转发 PDF…', () => this.files.shareImageFile(result.path, '图片合并.pdf'))
  }

  private edit(items: BookPage[], active: number, paper = this.state.paper): void {
    const retained = new Set(items.flatMap(item => [item.source.path, item.thumbnail]))
    const previous = new Set(this.state.items.flatMap(item => [item.source.path, item.thumbnail]))
    for (const path of previous) if (!retained.has(path)) this.files.releaseTempFile(path)
    if (this.state.result) this.files.releaseTempFile(this.state.result.path)
    this.update({ items, active, paper, result: null, error: '' })
  }

  private async run(progress: string, operation: () => Promise<void>): Promise<void> {
    if (this.disposed || this.state.busy) return
    this.update({ busy: true, progress, error: '' })
    try {
      await operation()
    } catch (error) {
      this.update({ error: error instanceof Error ? error.message : '文件处理失败，请重试。' })
    } finally {
      this.update({ busy: false, progress: '' })
      if (this.disposed) this.clear()
    }
  }

  private update(patch: Partial<PdfBookState>): void {
    const state = { ...this.state, ...patch }
    const item = state.items[state.active]
    state.preview = item ? previewFor(item, state.paper) : null
    this.state = state
    if (!this.disposed) this.changed(state)
  }
}
