import { progressText } from '../../core/job-text'
import { parsePages } from '../../core/page-range'
import { formatPdfRange } from '../../core/pdf-compose'
import { Poller, retryTransient, type Timer } from '../../core/poller'
import { saveToAlbum } from '../../services/album'
import { chooseOnePdf } from '../../services/media'
import * as pdfApi from '../../services/pdf-api'
import type { PdfImageInfo, PdfJobOptions, PdfJobStatus, PdfPageInfo } from '../../services/pdf-api'
import { makeThumbnail, previewImage, shareImageFile } from '../../services/pdf-images'
import { releaseTempFile } from '../../services/temp-files'

type Options = Required<Pick<PdfJobOptions, 'mode' | 'format' | 'dpi' | 'width' | 'gap'>> & { range: string | null }
type Job = Pick<PdfJobStatus, 'status' | 'position' | 'done' | 'total'> & { id: string }
// Keep only the thumbnail in page data. Save and share actions download the original.
type Thumbnail = { localPath?: string }
type ImageAction = 'save' | 'preview' | 'share'
type SourcePage = { page: number; selected: boolean; localPath?: string; failed?: boolean }
type PagePicker = { first: number; last: number; items: SourcePage[]; count: number; error: string }
type PdfApi = Omit<typeof pdfApi, 'downloadPdfThumbnail'> & {
  downloadPdfThumbnail?: typeof pdfApi.downloadPdfThumbnail
}

export interface PdfState extends Options {
  file: { id: string; name: string; pageCount: number | null; encrypted: boolean } | null
  picker: PagePicker | null
  remaining: { jobs: number; pages: number } | null
  needsPassword: boolean
  job: Job | null
  results: (PdfPageInfo & Thumbnail)[]
  long: (PdfImageInfo & Thumbnail) | null
  saving: { done: number; total: number } | null
  suggestedMaxWidth: number | null
  choosing: boolean
  unlocking: boolean
  starting: boolean
  cancelling: boolean
  imageAction: ImageAction | null
  error: string | null
  notice: string | null
}

const pdfMedia = { chooseOnePdf, saveToAlbum, makeThumbnail, previewImage, shareImageFile, releaseTempFile }
const timer: Timer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}
const defaults: Options = { mode: 'pages', format: 'png', dpi: 200, width: 1200, gap: 0, range: null }
const expired = progressText({ kind: 'pdf', status: 'expired' })
const permissionDenied = '请在设置中允许写入相册后重试。'
const GROUP_SIZE = 6

export function isPending(status?: PdfJobStatus['status']): boolean {
  return status === 'queued' || status === 'running'
}

function errorDetails(error: unknown): { code?: string; status?: number; message?: string; extra?: Record<string, unknown> } {
  return typeof error === 'object' && error !== null ? error : {}
}

function isExpired(error: unknown): boolean {
  const { code, status } = errorDetails(error)
  return code === 'JOB_NOT_FOUND' || code === 'JOB_EXPIRED' || status === 410
}

function messageFor(error: unknown, fallback: string): string {
  const { code, message } = errorDetails(error)
  if (code === 'JOB_EXPIRED') return expired
  return message || fallback
}

export class PdfStore {
  state: PdfState = {
    ...defaults,
    file: null, needsPassword: false, job: null, results: [], long: null, saving: null,
    suggestedMaxWidth: null, choosing: false, unlocking: false, starting: false, cancelling: false,
    imageAction: null, error: null, notice: null, picker: null, remaining: null,
  }

  private poller?: Poller<PdfJobStatus>
  private paused = false
  private revision = 0
  private selection?: object
  private previewPath?: string
  private quotaRequest = 0
  private readonly picked = new Set<number>()
  private groupRevision = 0
  private loadingSource = false
  private readonly listeners = new Set<(state: PdfState) => void>()

  constructor(
    private readonly api: PdfApi = pdfApi,
    private readonly media: typeof pdfMedia = pdfMedia,
  ) {}

  subscribe(fn: (state: PdfState) => void): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => { this.listeners.delete(fn) }
  }

  async choose(): Promise<void> {
    if (this.selection) return
    const selection = {}
    this.selection = selection
    this.update({ choosing: true })

    try {
      const { path, name, size } = await this.media.chooseOnePdf()
      try {
        if (this.selection !== selection) return
        if (size > 50_000_000) throw new Error('文件太大，请换一个较小的文件。')
        const previousFileId = this.state.file?.id
        const jobId = this.clearJob({ file: null, range: null, needsPassword: false, unlocking: false, remaining: null })
        void this.deleteResources(jobId, previousFileId)

        const { fileId, encrypted, pageCount } = await this.api.uploadPdf(path)
        if (this.selection !== selection) {
          void this.deleteResources(undefined, fileId)
          return
        }
        this.update({ file: { id: fileId, name, pageCount, encrypted }, needsPassword: encrypted && pageCount === null })
        void this.refreshQuota()
      } finally {
        this.media.releaseTempFile(path)
      }
    } catch (error) {
      if (this.selection === selection && !/\bcancel\b/i.test(errorDetails(error).message ?? '')) {
        this.update({ error: messageFor(error, '无法上传 PDF，请重试。') })
      }
    } finally {
      if (this.selection === selection) {
        this.selection = undefined
        this.update({ choosing: false })
      }
    }
  }

  async unlock(password: string): Promise<void> {
    const { file, needsPassword, unlocking, choosing } = this.state
    if (!file || !needsPassword || unlocking || choosing) return
    this.update({ unlocking: true, error: null })
    try {
      const { pageCount } = await this.api.unlockPdf(file.id, password)
      if (this.state.file === file) this.update({
        file: { ...file, pageCount }, needsPassword: false, unlocking: false,
      })
    } catch (error) {
      if (this.state.file !== file) return
      if (isExpired(error)) return this.clearExpiredFile()
      this.update({ error: messageFor(error, '无法解锁 PDF，请重试。'), unlocking: false })
    }
  }

  async setOptions(options: Partial<Options>): Promise<void> {
    const changed = (Object.keys(options) as (keyof Options)[]).some((key) => this.state[key] !== options[key])
    if (changed) await this.deleteResources(this.clearJob(options))
  }

  openPagePicker(): void {
    const { file, range, choosing, starting, imageAction, job, picker } = this.state
    if (!file?.pageCount || choosing || starting || imageAction || isPending(job?.status) || picker || this.paused) return
    try {
      for (const number of parsePages(range ?? `1-${file.pageCount}`, file.pageCount)) this.picked.add(number)
    } catch {
      // Invalid or over-limit text starts with an empty draft.
    }
    this.showGroup(1)
  }

  movePageGroup(step: number): void {
    if (this.state.picker) this.showGroup(this.state.picker.first + step * GROUP_SIZE)
  }

  togglePage(page: number): void {
    const picker = this.state.picker
    if (!picker?.items.some(item => item.page === page)) return
    if (this.picked.has(page)) this.picked.delete(page)
    else if (this.picked.size >= 100) {
      this.update({ picker: { ...picker, error: '每次最多转换 100 页，请先取消部分选择。' } })
      return
    } else this.picked.add(page)
    this.refreshPickedPages()
  }

  clearPickedPages(): void {
    this.picked.clear()
    this.refreshPickedPages()
  }

  applyPickedPages(): void {
    if (!this.state.picker || !this.picked.size) return
    const range = this.picked.size === this.state.file?.pageCount ? null : formatPdfRange(this.picked)
    this.closePagePicker()
    void this.setOptions({ range })
  }

  closePagePicker(): void {
    if (!this.state.picker) return
    this.releaseGroup()
    this.picked.clear()
    this.update({ picker: null })
  }

  private refreshPickedPages(): void {
    const picker = this.state.picker
    if (!picker) return
    const items = picker.items.map(item => ({ ...item, selected: this.picked.has(item.page) }))
    this.update({ picker: { ...picker, items, count: this.picked.size, error: '' } })
  }

  private releaseGroup(): void {
    this.groupRevision++
    for (const item of this.state.picker?.items ?? []) {
      if (item.localPath) this.media.releaseTempFile(item.localPath)
    }
  }

  private showGroup(first: number): void {
    const total = this.state.file?.pageCount
    if (!total || first < 1 || first > total) return
    this.releaseGroup()
    const last = Math.min(first + GROUP_SIZE - 1, total)
    const items = Array.from({ length: last - first + 1 }, (_, i) => ({ page: first + i, selected: this.picked.has(first + i) }))
    this.update({ picker: { first, last, items, count: this.picked.size, error: '' } })
    void this.loadSourceGroup()
  }

  private async loadSourceGroup(): Promise<void> {
    // Only one download in flight, including when the user quickly switches groups.
    if (this.loadingSource) return
    this.loadingSource = true
    try {
      while (this.state.picker && this.state.file && !this.paused) {
        const item = this.state.picker.items.find(page => !page.localPath && !page.failed)
        if (!item) break
        const revision = this.groupRevision
        const fileId = this.state.file.id
        let localPath: string | undefined
        try {
          localPath = await this.api.downloadPdfSourceThumbnail(fileId, item.page)
        } catch (error) {
          if (revision === this.groupRevision && isExpired(error)) return this.clearExpiredFile()
        }
        if (revision !== this.groupRevision || fileId !== this.state.file?.id) {
          if (localPath) this.media.releaseTempFile(localPath)
          continue
        }
        const picker = this.state.picker
        const items = picker.items.map(page => page.page === item.page ? { ...page, localPath, failed: !localPath } : page)
        this.update({ picker: { ...picker, items } })
      }
    } finally {
      this.loadingSource = false
    }
  }

  private async refreshQuota(): Promise<void> {
    const fileId = this.state.file?.id
    if (!fileId) return
    const request = ++this.quotaRequest
    try {
      const { pdfJobs, pdfPages } = await this.api.getQuota()
      if (this.state.file?.id !== fileId || request !== this.quotaRequest) return
      this.update({ remaining: {
        jobs: Math.max(0, pdfJobs.limit - pdfJobs.used), pages: Math.max(0, pdfPages.limit - pdfPages.used),
      } })
    } catch {
      if (this.state.file?.id === fileId && request === this.quotaRequest) this.update({ remaining: null })
    }
  }

  async applySuggestedWidth(): Promise<void> {
    const { suggestedMaxWidth } = this.state
    if (suggestedMaxWidth !== null) await this.setOptions({ width: suggestedMaxWidth })
  }

  async start(): Promise<void> {
    const { file, mode, format, dpi, width, gap, range, choosing, starting, job, cancelling, imageAction } = this.state
    if (!file || file.pageCount === null || choosing || starting || isPending(job?.status) || cancelling || imageAction) return
    // Choosing another file or changing any conversion option already invalidates this job.
    if (job?.status === 'done' && (this.state.results.length || this.state.long)) return

    try {
      parsePages(range ?? `1-${file.pageCount}`, file.pageCount)
      if (mode === 'long') {
        if (!Number.isInteger(width) || width < 1 || width > 2048) {
          throw new Error('长图宽度须为 1–2048 的整数像素。')
        }
        if (!Number.isInteger(gap) || gap < 0 || gap > 500) throw new Error('页间距须为 0–500 的整数像素。')
      }
    } catch (error) {
      this.update({ error: messageFor(error, '请检查转换选项。'), suggestedMaxWidth: null })
      return
    }

    void this.deleteResources(this.clearJob({ starting: true }))
    const revision = this.revision
    const options: PdfJobOptions = { mode, format, dpi, pages: range }
    if (mode === 'long') Object.assign(options, { width, gap })
    try {
      const { jobId, position, total } = await this.api.createPdfJob(file.id, options)
      if (revision !== this.revision) {
        await this.deleteResources(jobId)
        return
      }
      this.update({ job: { id: jobId, status: 'queued', position, done: 0, total }, starting: false })
      void this.refreshQuota()
      this.startPolling()
    } catch (error) {
      if (revision !== this.revision) return
      if (isExpired(error)) return this.clearExpiredFile()
      const { code, extra } = errorDetails(error)
      const suggested = extra?.suggestedMaxWidth
      const suggestedMaxWidth = code === 'LONG_IMAGE_TOO_LARGE' && typeof suggested === 'number'
        && Number.isInteger(suggested) && suggested > 0 && suggested <= 2048 ? suggested : null
      this.update({ starting: false, suggestedMaxWidth, error: messageFor(error, '无法开始转换，请重试。') })
    }
  }

  pause(): void {
    this.paused = true
    this.closePagePicker()
    this.poller?.pause()
  }

  resume(): void {
    this.paused = false
    if (this.poller) this.poller.resume()
    else this.startPolling()
  }

  async cancel(): Promise<void> {
    const { job, cancelling } = this.state
    if (!job || !isPending(job.status) || cancelling) return
    const revision = this.revision
    this.stopPolling()
    this.update({ cancelling: true, error: null })
    try {
      const cancelled = await this.api.cancelPdfJob(job.id)
      if (revision === this.revision) this.showStatus(job.id, cancelled)
    } catch (error) {
      if (revision === this.revision) this.update({ error: messageFor(error, '无法确认取消结果，请重试。') })
    } finally {
      if (revision === this.revision) {
        this.update({ cancelling: false })
        this.startPolling()
      }
    }
  }

  async loadThumbnail(page?: number): Promise<void> {
    const { job, cancelling, imageAction } = this.state
    const image = this.resultFor(page)
    if (!job || isPending(job.status) || !image || image.localPath || this.paused || cancelling || imageAction) return
    const revision = this.revision
    const current = () => revision === this.revision && !this.paused && !!this.resultFor(page)
    try {
      const thumbnail = await this.fetchThumbnail(job.id, page, image, current)
      if (!thumbnail) return
      if (!current() || this.resultFor(page)?.localPath) {
        this.media.releaseTempFile(thumbnail)
      } else if (page === undefined) {
        this.update({ long: { ...image, localPath: thumbnail } })
      } else {
        const results = this.state.results.map((item) => item.page === page ? { ...item, localPath: thumbnail } : item)
        this.update({ results })
      }
    } catch (error) {
      if (current() && !this.state.imageAction) this.handleImageError(error)
    }
  }

  private async fetchThumbnail(
    id: string, page: number | undefined, image: PdfImageInfo, current: () => boolean,
  ): Promise<string | undefined> {
    if (this.api.downloadPdfThumbnail) {
      try {
        return await this.api.downloadPdfThumbnail(id, page)
      } catch (error) {
        // A 404 covers older services and jobs published without a thumbnail.
        if (errorDetails(error).status !== 404) throw error
        if (!current() || this.state.imageAction) return
      }
    }
    return this.withDownload(id, page, current, (path) => this.media.makeThumbnail(path, image))
  }

  async preview(page?: number): Promise<void> {
    if (!this.resultFor(page)) return
    await this.runImageAction('preview', '无法预览图片，请重试。', async (id, current) => {
      await this.withDownload(id, page, current, async (path) => {
        await this.media.previewImage(path)
        if (!current()) return
        const previousPath = this.previewPath
        // Keep the path available to the native viewer until the next preview or cleanup.
        this.previewPath = path
        if (previousPath && previousPath !== path) this.media.releaseTempFile(previousPath)
      })
    })
  }

  async saveOne(page: number): Promise<void> {
    await this.saveImage(page)
  }

  async saveLong(): Promise<void> {
    await this.saveImage()
  }

  async saveAll(): Promise<void> {
    const { results, saving } = this.state
    const total = results.length
    const done = saving?.done ?? 0
    if (done >= total) return

    await this.runImageAction('save', '无法保存图片，请重试。', async (id, current) => {
      this.update({ saving: { done, total } })
      for (let index = done; index < total && current(); index++) {
        const outcome = await this.withDownload(id, results[index].page, current, this.media.saveToAlbum)
        if (!current()) return
        if (outcome === 'denied') this.update({ error: permissionDenied })
        if (outcome !== 'saved') return
        this.update({ saving: { done: index + 1, total } })
      }
    })
  }

  async shareLong(): Promise<void> {
    return this.sharePage()
  }

  async sharePage(page?: number): Promise<void> {
    if (!this.resultFor(page)) return
    const extension = this.state.format === 'jpeg' ? 'jpg' : 'png'
    const name = page === undefined ? 'PDF 长图' : `PDF 第 ${page} 页`
    await this.runImageAction('share', '无法转发图片，请重试。', async (id, current) => {
      await this.withDownload(id, page, current, (path) => this.media.shareImageFile(path, `${name}.${extension}`))
    })
  }

  async reset(): Promise<void> {
    this.selection = undefined
    const fileId = this.state.file?.id
    const jobId = this.clearJob({
      ...defaults, file: null, needsPassword: false, choosing: false, unlocking: false, remaining: null,
    })
    await this.deleteResources(jobId, fileId)
  }

  private startPolling(): void {
    const { job, cancelling } = this.state
    if (!job || !isPending(job.status) || this.paused || cancelling || this.poller) return

    const revision = this.revision
    this.poller = new Poller(
      () => this.api.getPdfJob(job.id),
      ({ status }) => !isPending(status),
      { timer, shouldRetry: retryTransient() },
    )
    this.poller.start(
      (status) => {
        if (revision !== this.revision) return
        if (!isPending(status.status)) this.stopPolling()
        this.showStatus(job.id, status)
      },
      (error) => {
        if (revision !== this.revision) return
        this.stopPolling()
        const stateJob = this.state.job ?? job
        this.update({ job: { ...stateJob, status: 'failed' }, error: messageFor(error, '无法查询转换进度，请重试。') })
      },
    )
  }

  private stopPolling(): void {
    this.poller?.stop()
    this.poller = undefined
  }

  private showStatus(id: string, { status, position = 1, done, total, pages, long, error }: PdfJobStatus): void {
    if (status !== this.state.job?.status) void this.refreshQuota()
    let message = isPending(status) ? this.state.error : null
    if (status === 'expired') message = expired
    if (status === 'failed') message = messageFor(error, '转换失败，请重试。')

    this.update({
      job: { id, status, position, done, total },
      results: status === 'expired' ? [] : pages,
      long: status === 'expired' ? null : long ?? null,
      error: message,
    })
  }

  private resultFor(page?: number): (PdfImageInfo & Thumbnail) | null {
    return page === undefined ? this.state.long : this.state.results.find((item) => item.page === page) ?? null
  }

  private async saveImage(page?: number): Promise<void> {
    if (!this.resultFor(page)) return
    await this.runImageAction('save', '无法保存图片，请重试。', async (id, current) => {
      const outcome = await this.withDownload(id, page, current, this.media.saveToAlbum)
      if (!current()) return
      if (outcome === 'denied') this.update({ error: permissionDenied })
      if (outcome === 'saved') this.update({ notice: '已保存到相册。' })
    })
  }

  private async runImageAction(
    action: ImageAction, fallback: string, execute: (id: string, current: () => boolean) => Promise<void>,
  ): Promise<void> {
    const { job, choosing, cancelling, imageAction } = this.state
    if (!job || choosing || cancelling || imageAction || isPending(job.status)) return
    const revision = this.revision
    const current = () => revision === this.revision
    this.update({ imageAction: action, error: null, notice: null })
    try {
      await execute(job.id, current)
    } catch (error) {
      if (current()) this.handleImageError(error, fallback)
    } finally {
      if (current()) this.update({ imageAction: null })
    }
  }

  private handleImageError(error: unknown, fallback?: string): void {
    const { job } = this.state
    if (job && isExpired(error)) {
      this.clearJob({ job: { ...job, status: 'expired' }, error: expired })
    } else if (fallback) {
      // A missing thumbnail alone still allows tapping the button to preview the original.
      this.update({ error: messageFor(error, fallback) })
    }
  }

  private clearExpiredFile(): void {
    const jobId = this.clearJob({
      file: null, range: null, needsPassword: false, unlocking: false, remaining: null,
      error: 'PDF 原文件已过期，请重新选择文件。',
    })
    void this.deleteResources(jobId)
  }

  private async withDownload<T>(
    id: string, page: number | undefined, current: () => boolean, use: (path: string) => Promise<T>,
  ): Promise<T | undefined> {
    const path = await (page === undefined ? this.api.downloadPdfLong(id) : this.api.downloadPdfPage(id, page))
    try {
      if (current()) return await use(path)
    } finally {
      if (path !== this.previewPath) this.media.releaseTempFile(path)
    }
  }

  private clearJob(patch: Partial<PdfState>): string | undefined {
    this.closePagePicker()
    const { job, results, long } = this.state
    this.revision++
    this.stopPolling()
    for (const image of [...results, long]) {
      if (image?.localPath) this.media.releaseTempFile(image.localPath)
    }
    if (this.previewPath) this.media.releaseTempFile(this.previewPath)
    this.previewPath = undefined
    this.update({
      job: null, results: [], long: null, saving: null,
      suggestedMaxWidth: null, starting: false, cancelling: false, imageAction: null, error: null, notice: null,
      ...patch,
    })
    return job?.id
  }

  private async deleteResources(jobId?: string, fileId?: string): Promise<void> {
    // Attempt cancellation before deleting the source that a running worker may still need.
    if (jobId) await this.api.deletePdfJob(jobId).catch(() => {})
    if (fileId) await this.api.deletePdfFile(fileId).catch(() => {})
  }

  private update(patch: Partial<PdfState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn(this.state)
  }
}

export const pdfStore = new PdfStore()
