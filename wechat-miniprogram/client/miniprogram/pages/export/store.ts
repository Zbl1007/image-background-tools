import { lockedPair, SIZE_PRESETS, validateSize, type Fit } from '../../core/fit'
import { encodeWithin, type EncodeResult } from '../../core/kb-search'
import { saveToAlbum } from '../../services/album'
import { encodeCanvas } from '../../services/canvas'
import { readImageInfo } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { withComposedPhoto, type ExportSource } from './draw'

export type { ExportSource } from './draw'

type Format = 'jpg' | 'png'
type ExportResult = EncodeResult & { width: number; height: number; format: Format }

export interface ExportState {
  format: Format
  preset: string
  width: number
  height: number
  lockRatio: boolean
  fit: Fit
  cropX: number
  cropY: number
  limitKB: number | null
  result: ExportResult | null
  generating: boolean
}

function initialState(source: ExportSource | null): ExportState {
  return {
    format: 'png', preset: 'original', width: source?.width ?? 0, height: source?.height ?? 0,
    lockRatio: true, fit: 'contain', cropX: 0.5, cropY: 0.5, limitKB: null, result: null, generating: false,
  }
}

export class ExportStore {
  state: ExportState
  private ratio: number
  private revision = 0
  private saving: ExportResult | null = null
  private readonly listeners = new Set<(state: ExportState) => void>()

  constructor(private source: ExportSource | null = null) {
    this.state = initialState(source)
    this.ratio = source ? source.width / source.height : 1
  }

  get hasSource(): boolean {
    return this.source !== null
  }

  get sizeError(): string | null {
    return validateSize(this.state.width, this.state.height)
  }

  get validationError(): string | null {
    if (!this.source) return '请返回证件照页选择照片。'
    const sizeError = this.sizeError
    if (sizeError) return sizeError
    const { limitKB } = this.state
    if (limitKB !== null && (!Number.isInteger(limitKB) || limitKB < 1 || limitKB > 100000)) {
      return '文件大小上限须为 1–100000 的整数 KB。'
    }
    return null
  }

  get hasRatioMismatch(): boolean {
    const { width, height } = this.state
    if (!this.source || this.sizeError) return false
    return Math.abs(this.source.width / this.source.height - width / height) > 0.001
  }

  get compositionNote(): string {
    if (!this.source || this.sizeError) return ''
    if (!this.hasRatioMismatch) return '照片比例匹配，按指定像素输出。'
    return this.state.fit === 'cover'
      ? '已裁剪填满。调整左右／上下位置，检查头顶和肩部是否完整。'
      : '完整保留照片，多余区域填底色；透明 PNG 则保留透明。'
  }

  subscribe(fn: (state: ExportState) => void): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => { this.listeners.delete(fn) }
  }

  setSource(source: ExportSource | null): void {
    this.source = source
    this.ratio = source ? source.width / source.height : 1
    this.invalidate({ ...initialState(source), generating: this.state.generating })
  }

  setPreset(preset: string): void {
    if (preset === 'custom') {
      this.updateRatio()
      this.invalidate({ preset })
      return
    }

    const size = SIZE_PRESETS.find(({ id }) => id === preset)
    if (!size || !this.source) return
    const width = 'w' in size ? size.w : this.source.width
    const height = 'h' in size ? size.h : this.source.height
    this.ratio = width / height
    this.invalidate({ preset, width, height })
  }

  setWidth(width: number): void {
    const height = this.state.lockRatio && width > 0 ? lockedPair('w', width, this.ratio) : this.state.height
    this.invalidate({ preset: 'custom', width, height })
  }

  setHeight(height: number): void {
    const width = this.state.lockRatio && height > 0 ? lockedPair('h', height, this.ratio) : this.state.width
    this.invalidate({ preset: 'custom', width, height })
  }

  setLockRatio(lockRatio: boolean): void {
    this.updateRatio()
    this.invalidate({ lockRatio })
  }

  setFit(fit: Fit): void {
    this.invalidate({ fit })
  }

  setCrop(cropX: number, cropY: number): void {
    this.invalidate({ cropX: Math.min(1, Math.max(0, cropX)), cropY: Math.min(1, Math.max(0, cropY)) })
  }

  setLimit(limitKB: number | null): void {
    this.invalidate({ limitKB })
  }

  setFormat(format: Format): void {
    this.invalidate({ format })
  }

  clearResult(): void {
    this.invalidate({})
  }

  async preview(isCurrent: () => boolean): Promise<string | undefined> {
    const source = this.source
    if (!source || this.sizeError) return
    const options = this.state
    const scale = Math.min(1, 440 / options.width, 280 / options.height)
    const width = Math.max(1, Math.round(options.width * scale))
    const height = Math.max(1, Math.round(options.height * scale))
    const file = await withComposedPhoto(source, options, { width, height, transparent: false }, isCurrent,
      (canvas) => encodeCanvas(canvas, 'png'))
    return file?.path
  }

  async generate(transparent: boolean): Promise<void> {
    if (this.state.generating || this.saving) return
    const source = this.source
    const error = this.validationError
    if (error || !source) throw new Error(error ?? '请返回证件照页选择照片。')

    this.invalidate({ generating: true })
    const options = this.state
    const { width, height, limitKB } = options
    const format = transparent ? 'png' : options.format
    const revision = this.revision
    const isCurrent = () => this.revision === revision
    const attempts = new Set<string>()

    try {
      const encoded = await withComposedPhoto(source, options, { width, height, transparent }, isCurrent,
        (canvas) => encodeWithin(async (quality) => {
          if (!isCurrent()) throw new Error('图片或设置已变化，请重新生成。')
          const file = await encodeCanvas(canvas, format, quality)
          attempts.add(file.path)
          return file
        }, format, limitKB === null ? null : limitKB * 1000))
      if (!encoded || !isCurrent()) return

      const actual = await readImageInfo(encoded.path)
      if (!isCurrent()) return
      if (actual.width !== width || actual.height !== height || actual.type !== (format === 'jpg' ? 'jpeg' : 'png')) {
        throw new Error('生成文件的格式或尺寸与设置不符，请重新生成。')
      }
      attempts.delete(encoded.path)
      this.update({ result: { ...encoded, width: actual.width, height: actual.height, format } })
    } catch (error) {
      if (isCurrent()) throw error
    } finally {
      for (const path of attempts) releaseTempFile(path)
      this.update({ generating: false })
    }
  }

  async save(): ReturnType<typeof saveToAlbum> {
    const { result } = this.state
    if (!result?.ok) throw new Error(result?.reason ?? '请先生成并检查照片。')
    if (this.saving) throw new Error('正在保存图片，请稍候。')

    this.saving = result
    try {
      return await saveToAlbum(result.path)
    } finally {
      this.saving = null
      if (this.state.result !== result) releaseTempFile(result.path)
    }
  }

  private updateRatio(): void {
    const { width, height } = this.state
    if (!this.sizeError) this.ratio = width / height
  }

  private invalidate(patch: Partial<ExportState>): void {
    this.revision++
    const { result } = this.state
    this.update({ ...patch, result: null })
    if (result && result !== this.saving) releaseTempFile(result.path)
  }

  private update(patch: Partial<ExportState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn(this.state)
  }
}

export const exportStore = new ExportStore()
