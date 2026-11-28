import { progressText } from '../../core/job-text'
import { parsePages } from '../../core/page-range'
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

export interface PdfState extends Options {
  file: { id: string; name: string; pageCount: number | null; encrypted: boolean } | null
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

export function isPending(status?: PdfJobStatus['status']): boolean {
  return status === 'queued' || status === 'running'
}

function errorDetails(error: unknown): { code?: string; message?: string; extra?: Record<string, unknown> } {
  return typeof error === 'object' && error !== null ? error : {}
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
    imageAction: null, error: null, notice: null,
  }

  private poller?: Poller<PdfJobStatus>
  private paused = false
  private revision = 0
  private selection?: object
  private previewPath?: string
  private readonly listeners = new Set<(state: PdfState) => void>()

  constructor(
    private readonly api: typeof pdfApi = pdfApi,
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
        const jobId = this.clearJob({ file: null, range: null, needsPassword: false, unlocking: false })
        void this.deleteResources(jobId, previousFileId)

        const { fileId, encrypted, pageCount } = await this.api.uploadPdf(path)
        if (this.selection !== selection) {
          void this.deleteResources(undefined, fileId)
          return
        }
        this.update({ file: { id: fileId, name, pageCount, encrypted }, needsPassword: encrypted && pageCount === null })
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
      if (this.state.file === file) this.update({ error: messageFor(error, '无法解锁 PDF，请重试。'), unlocking: false })
    }
  }

  async setOptions(options: Partial<Options>): Promise<void> {
    const changed = (Object.keys(options) as (keyof Options)[]).some((key) => this.state[key] !== options[key])
    if (changed) await this.deleteResources(this.clearJob(options))
  }

  async applySuggestedWidth(): Promise<void> {
    const { suggestedMaxWidth } = this.state
    if (suggestedMaxWidth !== null) await this.setOptions({ width: suggestedMaxWidth })
  }

  async start(): Promise<void> {
    const { file, mode, format, dpi, width, gap, range, choosing, starting, job, cancelling, imageAction } = this.state
    if (!file || file.pageCount === null || choosing || starting || isPending(job?.status) || cancelling || imageAction) return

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
      this.startPolling()
    } catch (error) {
      if (revision !== this.revision) return
      const { code, extra } = errorDetails(error)
      const suggested = extra?.suggestedMaxWidth
      const suggestedMaxWidth = code === 'LONG_IMAGE_TOO_LARGE' && typeof suggested === 'number'
        && Number.isInteger(suggested) && suggested > 0 && suggested <= 2048 ? suggested : null
      this.update({ starting: false, suggestedMaxWidth, error: messageFor(error, '无法开始转换，请重试。') })
    }
  }

  pause(): void {
    this.paused = true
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
      // DELETE removes the output of a finished job. Check for completion since the last poll.
      const latest = await this.api.getPdfJob(job.id).catch(() => undefined)
      if (revision !== this.revision) return
      if (latest && !isPending(latest.status)) {
        this.showStatus(job.id, latest)
        return
      }

      await this.api.deletePdfJob(job.id)
      if (revision !== this.revision) return
      if (latest) this.showStatus(job.id, { ...latest, status: 'cancelled' })
      else this.update({ job: { ...job, status: 'cancelled' } })
      const cancelled = await this.api.getPdfJob(job.id)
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
      const thumbnail = await this.withDownload(job.id, page, current, (path) => this.media.makeThumbnail(path, image))
      if (!thumbnail) return
      if (!current() || this.resultFor(page)?.localPath) {
        this.media.releaseTempFile(thumbnail)
      } else if (page === undefined) {
        this.update({ long: { ...image, localPath: thumbnail } })
      } else {
        const results = this.state.results.map((item) => item.page === page ? { ...item, localPath: thumbnail } : item)
        this.update({ results })
      }
    } catch {
      // The original can still be opened from the grid when thumbnail generation fails.
    }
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
    if (!this.state.long) return
    const extension = this.state.format === 'jpeg' ? 'jpg' : 'png'
    await this.runImageAction('share', '无法转发长图，请重试。', async (id, current) => {
      await this.withDownload(id, undefined, current, (path) => this.media.shareImageFile(path, `PDF 长图.${extension}`))
    })
  }

  async reset(): Promise<void> {
    this.selection = undefined
    const fileId = this.state.file?.id
    const jobId = this.clearJob({
      ...defaults, file: null, needsPassword: false, choosing: false, unlocking: false,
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
      if (current()) this.update({ error: messageFor(error, fallback) })
    } finally {
      if (current()) this.update({ imageAction: null })
    }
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
