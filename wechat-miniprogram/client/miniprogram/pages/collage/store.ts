import { clampJunction, count, layout, placement, TEMPLATES, type Layout, type PhotoState } from '../../core/collage-layout'
import { parseHex } from '../../core/color'
import { orientedSize } from '../../core/orientation'
import { saveToAlbum } from '../../services/album'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { readImageInfo, type ChosenImage } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { drawCell, drawPaper, PAPER_LOOKS, type PaperLook } from './draw'

export const MAX_COLLAGE_PHOTOS = 24
const DEFAULT_FRAME = { offsetX: 0, offsetY: 0, zoom: 1, angle: 0 }
const templatesById = new Map(TEMPLATES.map((template) => [template.id, template]))

export interface CollagePhoto extends ChosenImage {
  id: string
  w: number
  h: number
}

type Slot = PhotoState & { photoId: string }

interface CollageResult {
  ok: true
  path: string
  size: number
  width: number
  height: number
  format: 'jpg' | 'png'
}

export interface CollageState {
  templateId: string
  groupFilter: string
  countFilter: number
  photos: CollagePhoto[]
  slots: (Slot | null)[]
  spares: Slot[]
  selected: number | null
  look: PaperLook
  ratio: 'template' | number
  margin: number
  gap: number
  paper: string
  caption: string
  junction: { x: number; y: number }
  format: 'jpg' | 'png'
  longEdge: 1080 | 2160
  generating: boolean
  result: CollageResult | null
}

function occupied(slots: CollageState['slots']): Slot[] {
  return slots.filter((slot): slot is Slot => slot !== null)
}

function distribute(ordered: Slot[], capacity: number) {
  return {
    slots: Array.from({ length: capacity }, (_, index) => ordered[index] ?? null),
    spares: ordered.slice(capacity),
  }
}

export class CollageStore {
  state: CollageState = {
    templateId: 'auto', groupFilter: '', countFilter: 0, photos: [], slots: [null], spares: [], selected: null,
    look: 'warm', ratio: 'template', margin: 4, gap: 1.5, paper: PAPER_LOOKS[0].paper, caption: '',
    junction: { x: 0.5, y: 0.5 }, format: 'jpg', longEdge: 2160, generating: false, result: null,
  }

  private nextId = 0
  private revision = 0
  private saving: CollageResult | null = null

  get template() {
    return templatesById.get(this.state.templateId)!
  }

  get missing(): number {
    return this.state.slots.filter((slot) => slot === null).length
  }

  plan(): Layout {
    const state = this.state
    return layout(this.template, state.photos.length, { ...state, caption: !!state.caption.trim() })
  }

  setFilters(groupFilter: string, countFilter: number): void {
    this.state = { ...this.state, groupFilter, countFilter }
  }

  setTemplate(id: string): void {
    const template = templatesById.get(id)
    if (!template || id === this.state.templateId) return
    const ordered = [...occupied(this.state.slots), ...this.state.spares]
    this.invalidate({
      templateId: id,
      ...distribute(ordered, count(template, this.state.photos.length)),
      selected: ordered.length ? 0 : null,
    })
  }

  add(files: readonly ChosenImage[], target: number | null = null): void {
    const { photos, slots, spares, selected } = this.state
    const added = files.slice(0, MAX_COLLAGE_PHOTOS - photos.length).map((source): CollagePhoto => {
      const { width: w, height: h } = orientedSize(source.width, source.height, source.orientation)
      return { ...source, id: String(++this.nextId), w, h }
    })
    if (added.length) {
      const all = [...photos, ...added]
      const frames = added.map(({ id, w, h }) => ({ ...DEFAULT_FRAME, photoId: id, w, h }))
      const active = Array.from({ length: count(this.template, all.length) }, (_, i) => slots[i] ?? null)
      const reserve = spares.slice()
      const destination = target !== null && this.hasSlot(target) ? target : null
      if (destination !== null) {
        const displaced = active[destination]
        if (displaced) reserve.push(displaced)
        active[destination] = frames.shift()!
      }
      for (let i = 0; i < active.length && frames.length; i++) {
        if (!active[i]) active[i] = frames.shift()!
      }
      this.invalidate({
        photos: all, slots: active, spares: [...reserve, ...frames], selected: destination ?? selected ?? 0,
      })
    }
    this.releaseUnusedInputs(files.slice(added.length))
  }

  select(i: number): void {
    if (this.hasSlot(i)) this.state = { ...this.state, selected: i }
  }

  fillSlot(i: number, photoId: string): void {
    if (!this.hasSlot(i)) return
    const from = this.state.slots.findIndex((slot) => slot?.photoId === photoId)
    if (from >= 0) {
      this.swap(from, i)
      return
    }

    const spareIndex = this.state.spares.findIndex((slot) => slot.photoId === photoId)
    if (spareIndex < 0) return
    const slots = this.state.slots.slice()
    const spares = this.state.spares.slice()
    const displaced = slots[i]
    slots[i] = spares[spareIndex]
    spares.splice(spareIndex, 1, ...(displaced ? [displaced] : []))
    this.invalidate({ slots, spares, selected: i })
  }

  swap(i: number, j: number): void {
    if (i === j || !this.hasSlot(i) || !this.hasSlot(j)) return
    const slots = this.state.slots.slice()
    const from = slots[i]
    slots[i] = slots[j]
    slots[j] = from
    this.invalidate({ slots, selected: j })
  }

  removePhoto(id: string): void {
    const removed = this.state.photos.find((photo) => photo.id === id)
    if (!removed) return
    const photos = this.state.photos.filter((photo) => photo.id !== id)
    const active = this.state.slots.map((slot) => slot?.photoId === id ? null : slot)
    const reserve = this.state.spares.filter((slot) => slot.photoId !== id)
    const { slots, spares } = this.template.id === 'auto'
      ? distribute([...occupied(active), ...reserve], count(this.template, photos.length))
      : { slots: active, spares: reserve }
    const selected = this.state.selected === null ? null : Math.min(this.state.selected, slots.length - 1)
    this.invalidate({ photos, slots, spares, selected })
    this.releaseUnusedInputs([removed])
  }

  clear(): void {
    const { photos } = this.state
    this.invalidate({ ...distribute([], count(this.template, 0)), photos: [], selected: null })
    this.releaseUnusedInputs(photos)
  }

  nudge(dx: number, dy: number): void {
    this.editFrame((slot, cell) => {
      const view = placement(slot, cell)
      return { offsetX: view.dx / cell.w + dx, offsetY: view.dy / cell.h + dy }
    })
  }

  setZoom(zoom: number): void {
    this.editFrame(() => ({ zoom: Math.max(1, Math.min(3, zoom)) }))
  }

  rotate90(dir: -1 | 1): void {
    const { selected, slots } = this.state
    const slot = selected === null ? null : slots[selected]
    if (slot) this.setAngle(slot.angle + dir * 90)
  }

  setAngle(angle: number): void {
    if (!Number.isFinite(angle)) return
    const turn = angle % 360
    const normalized = turn - (turn > 180 ? 360 : turn < -180 ? -360 : 0)
    this.editFrame(() => ({ angle: normalized }))
  }

  resetFrame(): void {
    this.editFrame(() => DEFAULT_FRAME)
  }

  setJunction(x: number, y: number): void {
    this.invalidate({ junction: { x: clampJunction(x), y: clampJunction(y) } })
  }

  centerJunction(): void {
    this.setJunction(0.5, 0.5)
  }

  setLook(look: PaperLook): void {
    const preset = PAPER_LOOKS.find(({ value }) => value === look)
    if (preset) this.invalidate({ look, paper: preset.paper })
  }

  setPaper(input: string): boolean {
    const paper = parseHex(input)
    if (paper) this.invalidate({ paper })
    return paper !== null
  }

  setRatio(ratio: CollageState['ratio']): void {
    this.invalidate({ ratio })
  }

  setMargin(margin: number): void {
    this.invalidate({ margin: Math.max(0, Math.min(12, margin)) })
  }

  setGap(gap: number): void {
    this.invalidate({ gap: Math.max(0, Math.min(6, gap)) })
  }

  setCaption(caption: string): void {
    this.invalidate({ caption: caption.slice(0, 50) })
  }

  setFormat(format: CollageState['format']): void {
    this.invalidate({ format })
  }

  setLongEdge(longEdge: CollageState['longEdge']): void {
    this.invalidate({ longEdge })
  }

  clearResult(): void {
    this.invalidate({})
  }

  async generate(): Promise<void> {
    if (this.state.generating || this.saving) return
    const missing = this.missing
    if (missing) throw new Error(`还需要 ${missing} 张照片才能保存。`)

    this.invalidate({ generating: true })
    const snapshot = this.state
    const sheet = this.plan()
    const { width, height } = sheet
    const revision = this.revision
    const isCurrent = () => revision === this.revision
    const photos = new Map(snapshot.photos.map((photo) => [photo.id, photo]))
    let pendingPath: string | undefined

    try {
      const encoded = await withWorkCanvas(width, height, async (canvas) => {
        try {
          if (!isCurrent()) return
          const ctx = canvas.getContext('2d')
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          drawPaper(ctx, sheet, snapshot)
          for (const [i, cell] of sheet.cells.entries()) {
            const frame = snapshot.slots[i]!
            const photo = photos.get(frame.photoId)!
            const image = await loadImage(canvas, photo.path)
            if (!isCurrent()) return
            drawCell(ctx, cell, frame, photo, image)
          }
          const file = await encodeCanvas(canvas, snapshot.format, 0.98)
          pendingPath = file.path
          return file
        } finally {
          canvas.width = 1
          canvas.height = 1
        }
      })
      if (!encoded || !isCurrent()) return

      const actual = await readImageInfo(encoded.path)
      if (!isCurrent()) return
      if (actual.width !== width || actual.height !== height || actual.type !== (snapshot.format === 'jpg' ? 'jpeg' : 'png')) {
        throw new Error('生成的拼图格式或尺寸与设置不符，请重新生成。')
      }
      this.state = { ...this.state, result: { ...encoded, width, height, format: snapshot.format, ok: true } }
      pendingPath = undefined
    } catch (error) {
      if (isCurrent()) throw error
    } finally {
      if (pendingPath) releaseTempFile(pendingPath)
      this.state = { ...this.state, generating: false }
    }
  }

  async save(): ReturnType<typeof saveToAlbum> {
    const { result } = this.state
    if (!result) throw new Error('请先生成并检查拼图。')
    if (this.saving) throw new Error('正在保存图片，请稍候。')
    this.saving = result
    try {
      return await saveToAlbum(result.path)
    } finally {
      this.saving = null
      if (result !== this.state.result) releaseTempFile(result.path)
    }
  }

  private editFrame(patch: (slot: Slot, cell: Layout['cells'][number]) => Partial<PhotoState>): void {
    const { selected, slots } = this.state
    if (selected === null || !slots[selected]) return
    const cell = this.plan().cells[selected]
    const slot = slots[selected]
    const next = { ...slot, ...patch(slot, cell) }
    const { dx, dy } = placement(next, cell)
    const updated = slots.slice()
    updated[selected] = { ...next, offsetX: dx / cell.w, offsetY: dy / cell.h }
    this.invalidate({ slots: updated })
  }

  private hasSlot(i: number): boolean {
    return Number.isInteger(i) && i >= 0 && i < this.state.slots.length
  }

  private releaseUnusedInputs(files: readonly { path: string }[]): void {
    const keep = new Set(this.state.photos.map(({ path }) => path))
    for (const path of new Set(files.map((file) => file.path))) {
      if (!keep.has(path)) releaseTempFile(path)
    }
  }

  private invalidate(patch: Partial<CollageState>): void {
    const { result } = this.state
    this.revision++
    this.state = { ...this.state, ...patch, result: null }
    if (result && result !== this.saving) releaseTempFile(result.path)
  }
}

export const collageStore = new CollageStore()
