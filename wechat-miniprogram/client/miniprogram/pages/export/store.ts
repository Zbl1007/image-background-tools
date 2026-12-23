import { colorName, parseHex } from '../../core/color'
import { lockedPair, validateSize } from '../../core/fit'
import { PHOTO_SPECS, encodeSpec, validateKB, type PhotoSpec } from '../../core/photo-spec'
import { saveToAlbum } from '../../services/album'
import { encodeCanvas } from '../../services/canvas'
import { releaseTempFile } from '../../services/temp-files'
import { withComposedPhoto, type ExportSource } from './draw'
import { renderOutput, type ExportResult, type OutputKind, type OutputOptions } from './output'

export type { ExportSource } from './draw'

type Size = Pick<PhotoSpec, 'width' | 'height'>
interface BatchItem extends Size {
  color: string
  label: string
  status: '等待' | '处理中' | '已保存' | '失败'
  error: string
}

export interface ExportDraft extends OutputOptions {
  preset: string
  lockRatio: boolean
}

export interface ExportState extends ExportDraft {
  result: ExportResult | null
  generating: boolean
  specOnly: boolean
  batch: BatchItem[]
  batching: boolean
}

function initialState(source: ExportSource | null, specOnly = false): ExportState {
  const preset = PHOTO_SPECS[0]
  return {
    format: specOnly ? preset.format : 'png', preset: specOnly ? preset.id : 'original',
    width: specOnly ? preset.width : source?.width ?? 0, height: specOnly ? preset.height : source?.height ?? 0,
    color: source?.maskPath ? source.color : null, lockRatio: true, fit: specOnly ? preset.fit : 'contain',
    cropX: 0.5, cropY: 0.5, minKB: null, limitKB: null, result: null, generating: false,
    specOnly, batch: [], batching: false,
  }
}

const missingPhoto = '请返回证件照页选择照片。'

export class ExportStore {
  state: ExportState
  private ratio: number
  private revision = 0
  private saving: ExportResult | null = null
  private outputKind: OutputKind = 'photo'
  private batchRun?: { stopped: boolean }
  private readonly listeners = new Set<(state: ExportState) => void>()

  constructor(private source: ExportSource | null = null) {
    this.state = initialState(source)
    this.ratio = source ? source.width / source.height : 1
  }

  get hasSource(): boolean {
    return this.source !== null
  }

  get hasMask(): boolean {
    return Boolean(this.source?.maskPath)
  }

  get sizeError(): string | null {
    return validateSize(this.state.width, this.state.height)
  }

  get validationError(): string | null {
    if (!this.source && !this.state.specOnly) return missingPhoto
    return this.sizeError ?? validateKB(this.state.minKB, this.state.limitKB)
  }

  get specCode(): string {
    return this.validationError ? '' : encodeSpec(this.state)
  }

  get draft(): ExportDraft {
    const { format, width, height, preset, color, fit, cropX, cropY, lockRatio, minKB, limitKB } = this.state
    return { format, width, height, preset, color, fit, cropX, cropY, lockRatio, minKB, limitKB }
  }

  get canRetryJpg(): boolean {
    const { result, limitKB } = this.state
    return this.outputKind === 'photo' && result?.format === 'png' && limitKB !== null && result.size > limitKB * 1000
  }

  get hasRatioMismatch(): boolean {
    const { width, height } = this.state
    if (!this.source || this.sizeError) return false
    return Math.abs(this.source.width / this.source.height - width / height) > 0.001
  }

  get cropAxis(): 'x' | 'y' | '' {
    if (!this.source || !this.hasRatioMismatch || this.state.fit !== 'cover') return ''
    return this.source.width / this.source.height > this.state.width / this.state.height ? 'x' : 'y'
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

  setSource(source: ExportSource | null, draft?: ExportDraft, specOnly = false): void {
    this.source = source
    const state = initialState(source, specOnly)
    if (source && draft) {
      Object.assign(state, draft)
      if (source.maskPath) state.color = source.color
    }
    this.ratio = validateSize(state.width, state.height) ? 1 : state.width / state.height
    this.invalidate(state)
  }

  applySpec(values: Partial<PhotoSpec>): void {
    const { width, height, ...other } = values
    const patch: Partial<ExportDraft> = { ...other }
    if (values.color === null && this.hasMask) patch.color = this.state.color
    if (width !== undefined && height !== undefined) {
      const preset = PHOTO_SPECS.find((item) => item.width === width && item.height === height)
      Object.assign(patch, { width, height, preset: preset?.id ?? 'custom' })
      this.ratio = width / height
    }
    this.invalidate(patch)
  }

  setPreset(preset: string): void {
    if (preset === 'custom') {
      this.updateRatio()
      this.invalidate({ preset })
      return
    }
    if (preset === 'original' && this.source) {
      const { width, height } = this.source
      this.ratio = width / height
      this.invalidate({ width, height, preset })
      return
    }
    const size = PHOTO_SPECS.find(({ id }) => id === preset)
    if (size) this.applySpec({ width: size.width, height: size.height, fit: size.fit, format: size.format })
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

  setFit(fit: PhotoSpec['fit']): void {
    this.invalidate({ fit })
  }

  setCrop(cropX: number, cropY: number): void {
    this.invalidate({ cropX: Math.min(1, Math.max(0, cropX)), cropY: Math.min(1, Math.max(0, cropY)) })
  }

  setMin(minKB: number | null): void {
    this.invalidate({ minKB })
  }

  setLimit(limitKB: number | null): void {
    this.invalidate({ limitKB })
  }

  setFormat(format: PhotoSpec['format']): void {
    this.invalidate({ format })
  }

  clearResult(): void {
    this.invalidate({}, false)
  }

  private get compositionSource(): ExportSource | null {
    const { color } = this.state
    const source = this.source
    return source?.maskPath && color ? { ...source, color } : source
  }

  async preview(isCurrent: () => boolean): Promise<string | undefined> {
    const source = this.compositionSource
    if (!source || this.sizeError) return
    const options = this.state
    const scale = Math.min(1, 440 / options.width, 280 / options.height)
    const width = Math.max(1, Math.round(options.width * scale))
    const height = Math.max(1, Math.round(options.height * scale))
    const file = await withComposedPhoto(source, options, { width, height, transparent: false }, isCurrent,
      (canvas) => encodeCanvas(canvas, 'png'))
    return file?.path
  }

  async retryJpg(): Promise<void> {
    if (!this.canRetryJpg || this.state.generating || this.saving) return
    this.setFormat('jpg')
    await this.generate(false)
  }

  generate(transparent: boolean): Promise<void> {
    return this.generateOutput(transparent ? 'transparent' : 'photo')
  }

  generatePrint(): Promise<void> {
    return this.generateOutput('print')
  }

  private async generateOutput(kind: OutputKind): Promise<void> {
    if (this.state.generating || this.saving || this.state.batching) return
    const source = this.compositionSource
    const error = kind === 'print' ? this.sizeError : this.validationError
    if (error || !source) throw new Error(error ?? missingPhoto)
    if (kind === 'transparent' && !source.maskPath) throw new Error('请先抠人像，再导出透明 PNG。')

    this.outputKind = kind
    this.invalidate({ generating: true }, false)
    const revision = this.revision
    const isCurrent = () => this.revision === revision
    try {
      const result = await renderOutput(source, this.state, kind, isCurrent)
      if (!result) return
      if (isCurrent()) this.update({ result })
      else releaseTempFile(result.path)
    } catch (error) {
      if (isCurrent()) throw error
    } finally {
      if (isCurrent()) this.update({ generating: false })
    }
  }

  setBatch(sizes: Size[], colors: string[]): void {
    const source = this.compositionSource
    if (!source || this.state.batching) return
    const unique = new Map<string, BatchItem>()
    // Without a mask the only version per size is the original photo, even
    // when the imported requirements specify a different background.
    const backgrounds = source.maskPath ? colors : [source.color]
    for (const { width, height } of sizes) {
      if (validateSize(width, height)) continue
      for (const hex of backgrounds) {
        const color = parseHex(hex)
        if (!color) continue
        const label = `${width} × ${height} · ${source.maskPath ? colorName(color) : '原照'}`
        unique.set(label, { width, height, color, label, status: '等待', error: '' })
      }
    }
    this.update({ batch: [...unique.values()] })
  }

  stopBatch(): void {
    if (this.batchRun) this.batchRun.stopped = true
  }

  async saveBatch(): Promise<void> {
    const source = this.compositionSource
    const options = this.draft
    const { batch, batching, generating } = this.state
    if (!source || !batch.length || batching || generating || this.saving || this.validationError) return
    const run = { stopped: false }
    this.batchRun = run
    const isCurrent = () => this.batchRun === run && !run.stopped
    this.update({ batching: true })
    try {
      for (const item of batch) {
        if (!isCurrent()) break
        if (item.status === '已保存') continue
        item.status = '处理中'
        item.error = ''
        this.update({ batch: [...batch] })
        let result: ExportResult | undefined
        try {
          const { width, height, color } = item
          result = await renderOutput({ ...source, color }, { ...options, width, height, color }, 'photo', isCurrent)
          if (!isCurrent() || !result) break
          if (!result.ok) throw new Error(result.reason)
          const outcome = await saveToAlbum(result.path, isCurrent)
          if (outcome === 'saved') item.status = '已保存'
          else {
            if (outcome === 'denied') {
              item.status = '失败'
              item.error = '请在设置中允许写入相册后重试。'
            }
            break
          }
        } catch (error) {
          if (!isCurrent()) break
          item.status = '失败'
          item.error = error instanceof Error ? error.message : '无法生成图片，请重试。'
        } finally {
          if (result) releaseTempFile(result.path)
          if (item.status === '处理中') item.status = '等待'
          if (this.batchRun === run) this.update({ batch: [...batch] })
        }
      }
    } finally {
      if (this.batchRun === run) {
        this.batchRun = undefined
        this.update({ batching: false })
      }
    }
  }

  async save(): ReturnType<typeof saveToAlbum> {
    const { result } = this.state
    if (!result?.ok) throw new Error(result?.reason ?? '请先生成并检查照片。')
    if (this.saving) throw new Error('正在保存图片，请稍候。')

    this.saving = result
    try {
      return await saveToAlbum(result.path, () => this.state.result === result)
    } finally {
      this.saving = null
      if (this.state.result !== result) releaseTempFile(result.path)
    }
  }

  private updateRatio(): void {
    const { width, height } = this.state
    if (!this.sizeError) this.ratio = width / height
  }

  private invalidate(patch: Partial<ExportState>, resetBatch = true): void {
    const keys = Object.keys(patch) as (keyof ExportState)[]
    if (resetBatch && keys.every(key => patch[key] === this.state[key])) return
    this.revision++
    const { result } = this.state
    if (resetBatch) this.batchRun = undefined
    this.update({ generating: false, ...(resetBatch ? { batch: [], batching: false } : {}), ...patch, result: null })
    if (result && result !== this.saving) releaseTempFile(result.path)
  }

  private update(patch: Partial<ExportState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn(this.state)
  }
}

export const exportStore = new ExportStore()
