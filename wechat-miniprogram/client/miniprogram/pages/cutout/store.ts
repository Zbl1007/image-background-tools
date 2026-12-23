import { parseHex } from '../../core/color'
import { progressText } from '../../core/job-text'
import type { PhotoSpec } from '../../core/photo-spec'
import { Poller, retryTransient, type Timer } from '../../core/poller'
import * as cutoutApi from '../../services/cutout-api'
import type { CutoutStatus } from '../../services/cutout-api'
import { releaseTempFile } from '../../services/temp-files'

type CutoutApi = Pick<typeof cutoutApi, 'submitCutout' | 'getCutout' | 'downloadMask' | 'deleteCutout'>

export interface CutoutState {
  photo: { path: string; width: number; height: number; original?: { width: number; height: number } } | null
  maskPath: string | null
  maskInfo: NonNullable<CutoutStatus['mask']> | null
  color: string
  feather: 0 | 1 | 2 | 3
  view: 'compare' | 'result' | 'transparent' | 'original'
  job: { id: string; status: CutoutStatus['status']; position?: number } | null
  quotaRevision: number
  spec: PhotoSpec | null
  error: string | null
}

interface ActiveJob {
  id?: string
  poller?: Poller<CutoutStatus> | Poller<string>
  done?: CutoutStatus
  download?: Promise<string>
}

const timer: Timer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}
const expired = progressText({ kind: 'cutout', status: 'expired' })
const failed = '抠图失败，请重试。'

function isPending(status: CutoutStatus['status']): boolean {
  return status === 'queued' || status === 'running'
}

function errorMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) return failed
  const { code, message, extra } = error as { code?: unknown; message?: unknown; extra?: { resetAt?: unknown } }
  if (code === 'JOB_EXPIRED' || code === 'JOB_NOT_FOUND') return expired

  const resetAt = extra?.resetAt
  if (code === 'QUOTA_EXCEEDED' && typeof message === 'string' && typeof resetAt === 'string') {
    const time = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}\+08:00$/.exec(resetAt)
    if (time) return `${message}\n额度恢复时间（北京时间）${time[1]} ${time[2]}。`
  }
  return typeof message === 'string' ? message : failed
}

export class CutoutStore {
  state: CutoutState = {
    photo: null,
    maskPath: null,
    maskInfo: null,
    color: '#FFFFFF',
    feather: 0,
    view: 'compare',
    job: null,
    quotaRevision: 0,
    spec: null,
    error: null,
  }

  private active?: ActiveJob
  private paused = false
  private readonly listeners = new Set<(state: CutoutState) => void>()

  constructor(
    private readonly api: CutoutApi = cutoutApi,
    private readonly releaseFile: (path: string) => void = releaseTempFile,
  ) {}

  get busy(): boolean {
    return this.active !== undefined
  }

  subscribe(fn: (state: CutoutState) => void): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => { this.listeners.delete(fn) }
  }

  async setPhoto(photo: CutoutState['photo']): Promise<void> {
    const previous = this.state
    const active = this.stop()
    const spec = photo ? previous.spec : null
    this.update({ photo, spec, maskPath: null, maskInfo: null, feather: 0, view: photo ? 'result' : 'compare', job: null, error: null })
    if (previous.photo && previous.photo.path !== photo?.path) this.releaseFile(previous.photo.path)
    if (previous.maskPath) this.releaseFile(previous.maskPath)
    if (active?.id) await this.deleteJob(active.id)
  }

  async submit(): Promise<void> {
    const { photo } = this.state
    if (!photo || this.active) return

    const active: ActiveJob = {}
    this.active = active
    this.update({ job: null, error: null })

    try {
      const { jobId, position } = await this.api.submitCutout(photo.path)
      if (this.active !== active) {
        // A cancelled upload can still create a task before its response arrives.
        await this.deleteJob(jobId)
        return
      }
      active.id = jobId
      this.update({ job: { id: jobId, status: 'queued', position } })
      if (!this.paused && this.active === active && !active.poller) this.startPolling(active, jobId)
    } catch (error) {
      if (this.active === active) this.finish(errorMessage(error))
    }
  }

  async cancel(): Promise<void> {
    const active = this.stop()
    if (!active) return
    this.update({ job: null, error: null })
    if (active.id) await this.deleteJob(active.id)
  }

  pause(): void {
    this.paused = true
    this.active?.poller?.pause()
  }

  resume(): void {
    this.paused = false
    const active = this.active
    if (!active?.id || this.state.error) return
    if (active.poller) active.poller.resume()
    else this.startPolling(active, active.id)
  }

  retry(): void {
    const active = this.active
    if (!active?.id || !this.state.error || this.paused) return
    this.update({ error: null })
    this.startPolling(active, active.id)
  }

  setColor(hex: string): void {
    const color = parseHex(hex)
    if (!color) return
    const spec = this.state.spec ? { ...this.state.spec, color } : null
    this.update({ color, spec, view: this.state.view === 'compare' ? 'compare' : 'result' })
  }

  acceptSpec(spec: PhotoSpec): void {
    this.update({ spec, color: spec.color ?? this.state.color })
  }

  consumeSpec(): PhotoSpec | null {
    const { spec } = this.state
    if (spec) this.update({ spec: null })
    return spec
  }

  setFeather(feather: CutoutState['feather']): void {
    this.update({ feather })
  }

  setView(view: CutoutState['view']): void {
    this.update({ view })
  }

  exportSource() {
    const { photo, maskPath, color, feather } = this.state
    if (!photo) throw new Error('请先选择照片。')
    return { photoPath: photo.path, maskPath, color, feather, width: photo.width, height: photo.height }
  }

  private startPolling(active: ActiveJob, id: string): void {
    if (this.active !== active || this.paused) return
    const onError = (error: unknown) => {
      if (this.active !== active) return
      if (retryTransient()(error, 1)) {
        this.update({ error: errorMessage(error) })
        return
      }
      this.finish(errorMessage(error))
    }
    if (active.done) {
      // A hidden page can still receive a completed download. Reuse its promise
      // on resume, and let stop() reclaim it if the user leaves instead.
      const download = new Poller(() => {
        active.download ??= this.api.downloadMask(id).catch((error) => {
          active.download = undefined
          throw error
        })
        return active.download
      }, () => true, { timer, shouldRetry: retryTransient() })
      active.poller = download
      download.start((maskPath) => {
        active.download = undefined
        void this.deleteJob(id)
        const previousMask = this.state.maskPath
        this.stop()
        this.update({ job: null, maskPath, maskInfo: active.done?.mask ?? null, view: 'result' })
        if (previousMask && previousMask !== maskPath) this.releaseFile(previousMask)
      }, onError)
      return
    }
    const poller = new Poller(
      () => this.api.getCutout(id),
      ({ status }) => !isPending(status),
      { timer, shouldRetry: retryTransient() },
    )
    active.poller = poller
    poller.start((result) => this.onStatus(active, id, result), onError)
  }

  private onStatus(active: ActiveJob, id: string, result: CutoutStatus): void {
    if (this.active !== active) return
    const { status, position } = result
    if (status === 'queued' || status === 'running') {
      const job = status === 'queued' ? { id, status, position: position ?? 1 } : { id, status }
      this.update({ job })
      return
    }
    if (status !== 'done') {
      const message = status === 'expired' ? expired : result.error?.message
      this.finish(message ?? (status === 'failed' ? failed : null))
      return
    }

    active.done = result
    active.poller = undefined
    this.update({ job: { id, status } })
    this.startPolling(active, id)
  }

  private finish(error: string | null): void {
    this.stop()
    this.update({ job: null, error, quotaRevision: this.state.quotaRevision + 1 })
  }

  private stop(): ActiveJob | undefined {
    const active = this.active
    this.active = undefined
    active?.poller?.stop()
    if (active?.download) void active.download.then(this.releaseFile, () => {})
    return active
  }

  private update(patch: Partial<CutoutState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn(this.state)
  }

  private async deleteJob(id: string): Promise<void> {
    try {
      await this.api.deleteCutout(id)
    } catch {
      // Offline cleanup is handled by the server's file expiry.
    }
    // A queued job is refunded by DELETE, possibly after a cancelled upload
    // returns its ID. The editor can become idle before that refund settles.
    this.update({ quotaRevision: this.state.quotaRevision + 1 })
  }
}

export const cutoutStore = new CutoutStore()
