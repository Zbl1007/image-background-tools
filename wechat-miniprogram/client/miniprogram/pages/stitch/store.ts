import { parseHex } from '../../core/color'
import { encodeWithin, type EncodeResult } from '../../core/kb-search'
import { orientedSize } from '../../core/orientation'
import { detectSeams, maskRect, measureStrip, resetChangedSeams, type Crop, type Mask, type Point } from '../../core/stitch-edit'
import { defaultWidth, planStitch, STITCH_LIMITS } from '../../core/stitch-plan'
import { saveToAlbum } from '../../services/album'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { readImageInfo, type ChosenImage } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { drawPiece, readRows, uprightPiece } from './draw'

type Format = 'png' | 'jpg'
export type StitchItem = ChosenImage & Crop & { id: string; masks: Mask[] }
type StitchResult = EncodeResult & { width: number; height: number; format: Format }

export interface StitchState {
  items: StitchItem[]
  width: number
  gap: number
  color: string
  format: Format
  transparent: boolean
  limitKB: number | null
  result: StitchResult | null
  notice: string
  generating: boolean
  scanning: boolean
  segment: number | null
}

export class StitchStore {
  state: StitchState = {
    items: [], width: 0, gap: 0, color: '#FFFFFF', format: 'png', transparent: false,
    limitKB: null, result: null, notice: '', generating: false, scanning: false, segment: null,
  }

  private nextId = 0
  private revision = 0
  private saving: StitchResult | null = null
  private readonly listeners = new Set<(state: StitchState) => void>()

  get limitError(): string | null {
    const { limitKB } = this.state
    if (limitKB !== null && (!Number.isInteger(limitKB) || limitKB < 1 || limitKB > 100000)) {
      return '文件上限须为 1–100000 的整数 KB。'
    }
    return null
  }

  layout() {
    const { items, width, gap } = this.state
    return measureStrip(items.map(uprightPiece), width, gap, STITCH_LIMITS)
  }

  plan(): ReturnType<typeof planStitch> {
    return this.output().plan
  }

  private output() {
    const { items, width, gap, segment } = this.state
    const range = segment === null ? null : this.layout().segments[segment]
    const selected = range ? items.slice(range.start, range.end) : items
    return { items: selected, plan: planStitch(selected.map(uprightPiece), width, gap) }
  }

  selectSegment(index: number | null): void {
    if (index !== null && !this.layout().segments[index]) return
    this.invalidate({ segment: index })
  }

  setCrop(id: string, edge: 'top' | 'bottom', pixels: number): void {
    const item = this.state.items.find(row => row.id === id)
    if (!item || !Number.isInteger(pixels) || pixels < 0) return
    const opposite = edge === 'top' ? item.bottom : item.top
    if (pixels + opposite >= uprightPiece(item).height) {
      this.update({ notice: '每张图片至少保留 1 行。' })
      return
    }
    const items = this.state.items.map(row => row === item ? { ...row, [edge]: pixels } : row)
    this.invalidate({ items, notice: '', segment: null })
  }

  clearCrops(): void {
    const items = this.state.items.map(item => ({ ...item, top: 0, bottom: 0 }))
    this.invalidate({ items, notice: '', segment: null })
  }

  addMask(id: string, start: Point, end: Point): void {
    const item = this.state.items.find(row => row.id === id)
    if (!item) return
    const rect = maskRect(uprightPiece(item), start, end)
    if (rect) this.updateMasks(item, [...item.masks, rect])
  }

  undoMask(id: string): void {
    const item = this.state.items.find(row => row.id === id)
    if (item?.masks.length) this.updateMasks(item, item.masks.slice(0, -1))
  }

  private updateMasks(item: StitchItem, masks: Mask[]): void {
    const items = this.state.items.map(row => row === item ? { ...row, masks } : row)
    this.invalidate({ items })
  }

  async detect(): Promise<void> {
    const { items, generating, scanning } = this.state
    if (items.length < 2 || generating || scanning) return
    this.invalidate({ scanning: true, notice: '正在识别接缝…' })
    const revision = this.revision
    const current = () => this.revision === revision
    try {
      const result = await detectSeams(items.map(uprightPiece), (_, index) => {
        this.update({ notice: `正在识别截图 ${index + 1} / ${items.length}…` })
        return readRows(items[index], current)
      }, current)
      if (!result || !current()) return
      const { crops, matched } = result
      this.invalidate({
        items: items.map((item, i) => ({ ...item, ...crops[i] })), segment: null,
        notice: `已识别 ${matched} 处接缝，${items.length - 1 - matched} 处需手调。`,
      })
    } catch {
      if (current()) this.update({ scanning: false, notice: '识别失败，请手动调整接缝。' })
    }
  }

  subscribe(fn: (state: StitchState) => void): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => { this.listeners.delete(fn) }
  }

  add(files: readonly ChosenImage[]): void {
    if (!files.length) return
    const remaining = STITCH_LIMITS.maxImages - this.state.items.length
    const added = files.slice(0, remaining).map((file) => ({
      ...file, id: String(++this.nextId), top: 0, bottom: 0, masks: [],
    }))
    const notice = files.length > added.length ? `最多 30 张，已添加前 ${added.length} 张。` : ''
    if (added.length) {
      const width = this.state.items.length ? this.state.width
        : defaultWidth(added.map((item) => orientedSize(item.width, item.height, item.orientation).width))
      this.invalidate({ items: [...this.state.items, ...added], width, notice, segment: null })
    } else {
      this.update({ notice })
    }
    this.releaseUnusedInputs(files.slice(added.length))
  }

  moveUp(id: string): void {
    this.move(id, -1)
  }

  moveDown(id: string): void {
    this.move(id, 1)
  }

  remove(id: string): void {
    const removed = this.state.items.find((item) => item.id === id)
    if (!removed) return
    const remaining = this.state.items.filter(item => item.id !== id)
    this.invalidate({ items: resetChangedSeams(this.state.items, remaining), notice: '', segment: null })
    this.releaseUnusedInputs([removed])
  }

  clear(): void {
    const { items } = this.state
    this.invalidate({ items: [], notice: '', segment: null })
    this.releaseUnusedInputs(items)
  }

  setWidth(width: number): void {
    this.invalidate({ width, segment: null })
  }

  setGap(gap: number): void {
    this.invalidate({ gap, segment: null })
  }

  setColor(hex: string): void {
    const color = parseHex(hex)
    if (color) this.invalidate({ color })
  }

  setFormat(format: Format): void {
    this.invalidate({ format })
  }

  setTransparent(transparent: boolean): void {
    this.invalidate({ transparent })
  }

  setLimit(limitKB: number | null): void {
    this.invalidate({ limitKB })
  }

  clearResult(): void {
    this.invalidate({})
  }

  async generate(): Promise<void> {
    if (this.state.generating || this.state.scanning || this.saving) return
    if (!this.state.items.length) throw new Error('请至少选择 1 张图片。')
    const { items, plan } = this.output()
    const { width, height, heights } = plan
    const limitError = this.limitError
    if (limitError) throw new Error(limitError)

    this.invalidate({ generating: true })
    const { gap, color, format, transparent, limitKB } = this.state
    const revision = this.revision
    const isCurrent = () => this.revision === revision
    const attempts = new Set<string>()

    try {
      const encoded = await withWorkCanvas(width, height, async (canvas) => {
        try {
          if (!isCurrent()) return
          const ctx = canvas.getContext('2d')
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          if (format !== 'png' || !transparent) {
            ctx.fillStyle = color
            ctx.fillRect(0, 0, width, height)
          }

          let top = 0
          for (const [index, item] of items.entries()) {
            const image = await loadImage(canvas, item.path)
            if (!isCurrent()) return
            drawPiece(ctx, image, item, width, heights[index], top)
            top += heights[index] + gap
          }
          ctx.setTransform(1, 0, 0, 1, 0, 0)

          return await encodeWithin(async (quality) => {
            if (!isCurrent()) throw new Error('图片或设置已变化，请重新生成。')
            const file = await encodeCanvas(canvas, format, quality)
            attempts.add(file.path)
            return file
          }, format, limitKB === null ? null : limitKB * 1000)
        } finally {
          canvas.width = 1
          canvas.height = 1
        }
      })
      if (!encoded || !isCurrent()) return

      const actual = await readImageInfo(encoded.path)
      if (!isCurrent()) return
      if (actual.width !== width || actual.height !== height || actual.type !== (format === 'jpg' ? 'jpeg' : 'png')) {
        throw new Error('生成长图的格式或尺寸与设置不符，请调整设置后重试。')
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
    if (!result?.ok) throw new Error(result?.reason ?? '请先拼接并检查长图。')
    if (this.saving) throw new Error('正在保存图片，请稍候。')

    this.saving = result
    try {
      return await saveToAlbum(result.path)
    } finally {
      this.saving = null
      if (this.state.result !== result) releaseTempFile(result.path)
    }
  }

  private move(id: string, offset: -1 | 1): void {
    const items = this.state.items.slice()
    const index = items.findIndex((item) => item.id === id)
    const target = index + offset
    if (index < 0 || target < 0 || target >= items.length) return
    const moved = items[index]
    items[index] = items[target]
    items[target] = moved
    this.invalidate({ items: resetChangedSeams(this.state.items, items), notice: '', segment: null })
  }

  private releaseUnusedInputs(files: readonly ChosenImage[]): void {
    const keep = new Set(this.state.items.map(({ path }) => path))
    for (const path of new Set(files.map((file) => file.path))) {
      if (!keep.has(path)) releaseTempFile(path)
    }
  }

  private invalidate(patch: Partial<StitchState>): void {
    this.revision++
    const { result } = this.state
    this.update({ scanning: false, notice: this.state.scanning ? '' : this.state.notice, ...patch, result: null })
    if (result && result !== this.saving) releaseTempFile(result.path)
  }

  private update(patch: Partial<StitchState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn(this.state)
  }
}

export const stitchStore = new StitchStore()
