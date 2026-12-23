import { count, layout, TEMPLATES, type Cell } from '../../core/collage-layout'
import { loadImage, selectPageNode } from '../../services/canvas'
import { chooseImages } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'
import { cellAt, drawPreview, makePreviewPhoto, PAPER_LOOKS, type PaperLook } from './draw'
import { collageStore, MAX_COLLAGE_PHOTOS, type CollageState } from './store'

const GROUPS = ['', ...new Set(TEMPLATES.map(({ group }) => group))]
const QUANTITIES = ['不限张数', ...Array.from({ length: 9 }, (_, i) => `${i + 1} 张`)]
const TOOLS = [
  { value: 'template', label: '模板' },
  { value: 'photos', label: '素材' },
  { value: 'frame', label: '取景' },
  { value: 'paper', label: '相纸' },
  { value: 'export', label: '导出' },
]
const RATIOS: { name: string; value: CollageState['ratio'] }[] = [
  { name: '跟随模板', value: 'template' },
  { name: '1:1 方形', value: 1 },
  { name: '3:4 竖版', value: 3 / 4 },
  { name: '4:3 横版', value: 4 / 3 },
  { name: '9:16 竖屏', value: 9 / 16 },
]

function miniatureCell({ x, y, w, h, points }: Cell): string {
  const bounds = `left:${x}rpx;top:${y}rpx;width:${w}rpx;height:${h}rpx;`
  if (!points) return bounds
  const polygon = points.map(([px, py]) => `${100 * (px - x) / w}% ${100 * (py - y) / h}%`).join(',')
  return `${bounds}clip-path:polygon(${polygon});`
}

const cards = TEMPLATES.map((template) => {
  const mini = layout(template, 3, { longEdge: 84, ratio: 'template', margin: 4, gap: 4, caption: false })
  const quantity = count(template, 0)
  return {
    id: template.id, name: template.name, group: template.group, quantity,
    label: template.id === 'auto' ? '1–9 张' : `${quantity} 张`,
    width: mini.width, height: mini.height,
    cells: mini.cells.map((cell, index) => ({ index, style: miniatureCell(cell) })),
  }
})

function visibleCards(groupFilter: string, countFilter: number) {
  return cards.filter((card) => (!groupFilter || card.group === groupFilter)
    && (!countFilter || card.id === 'auto' || card.quantity === countFilter))
}

interface PreviewPhoto {
  path: string
  image?: WechatMiniprogram.Image
  decodeFailed?: boolean
}

type DragTarget = { width: number; height: number } & ({ kind: 'photo'; index: number } | { kind: 'junction' })

interface Gesture {
  id: number
  x: number
  y: number
  moved: boolean
  ended: boolean
  target?: DragTarget
}

interface CollagePage {
  visible: boolean
  workReady: boolean
  preparing: boolean
  choosing: boolean
  saving: boolean
  previews: Map<string, PreviewPhoto | null>
  canvas?: WechatMiniprogram.Canvas
  example?: WechatMiniprogram.Image
  frame?: number
  gesture?: Gesture
}

Page({
  data: {
    tools: TOOLS,
    activeTool: 'template',
    groupOptions: GROUPS,
    quantityOptions: QUANTITIES,
    ratioOptions: RATIOS,
    paperLooks: PAPER_LOOKS,
    cards: visibleCards('', 0),
    groupFilter: '',
    countFilter: 0,
    templateId: 'auto',
    templateName: '按张数排版',
    selected: -1,
    hasFrame: false,
    zoom: 100,
    angle: 0,
    isCross: false,
    junctionX: 50,
    junctionY: 50,
    width: 2160,
    height: 2160,
    previewWidth: 548,
    maxPreviewWidth: 41,
    ratioIndex: 0,
    margin: 4,
    gap: 1.5,
    caption: '',
    look: 'warm' as PaperLook,
    paper: '#F8F4EC',
    longEdge: 2160,
    format: 'jpg' as CollageState['format'],
    tray: [] as { id: string; src: string; slot: number; label: string; w: number; h: number }[],
    full: false,
    missing: 1,
    result: null as CollageState['result'],
    busy: false,
    generating: false,
    saving: false,
    canGenerate: false,
    saved: false,
    photoError: '',
    previewError: '',
    paperError: '',
    exportError: '',
    saveError: '',
  },
  collagePage: undefined as CollagePage | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/collage/index',
    }
  },

  onLoad() {
    this.collagePage = { visible: false, workReady: false, preparing: false, choosing: false, saving: false, previews: new Map() }
    this.refreshFilters()
  },

  onReady() {
    const page = this.collagePage
    selectPageNode(this, '#collage-preview').fields({ node: true }, (result) => {
      if (!page || this.collagePage !== page) return
      page.canvas = result?.node as WechatMiniprogram.Canvas | undefined
      this.refresh()
      if (page.canvas) {
        void loadImage(page.canvas, '/assets/coast.jpg').then((image) => {
          if (this.collagePage !== page) return
          page.example = image
          this.schedulePreview()
        }, () => {
          // 示例加载失败时仍可直接点空格添加照片。
        })
      }
    }).exec()
  },

  onShow() {
    const page = this.collagePage
    if (!page) return
    page.visible = true
    this.refresh()
  },

  onHide() {
    const page = this.collagePage
    if (!page) return
    page.visible = false
    page.workReady = false
    page.gesture = undefined
    if (page.canvas) {
      if (page.frame !== undefined) page.canvas.cancelAnimationFrame(page.frame)
      page.frame = undefined
      page.canvas.width = 1
      page.canvas.height = 1
    }
    for (const preview of page.previews.values()) {
      if (preview) delete preview.image
    }
    if (collageStore.state.generating) collageStore.clearResult()
  },

  onUnload() {
    this.onHide()
    const page = this.collagePage
    this.collagePage = undefined
    if (page) {
      for (const preview of page.previews.values()) {
        if (preview) releaseTempFile(preview.path)
      }
      collageStore.clear()
    }
  },

  onWorkCanvasReady() {
    const page = this.collagePage
    if (!page) return
    page.workReady = true
    this.refresh()
  },

  refresh() {
    const page = this.collagePage
    if (!page?.visible) return
    const state = collageStore.state
    const { width, height, cross } = collageStore.plan()
    const occupied = new Map(state.slots.flatMap((slot, i) => slot ? [[slot.photoId, i] as const] : []))
    const ids = new Set(state.photos.map(({ id }) => id))
    for (const [id, preview] of page.previews) {
      if (!ids.has(id)) {
        if (preview) releaseTempFile(preview.path)
        page.previews.delete(id)
      } else if (preview && !occupied.has(id)) {
        // 素材栏只引用缩略图文件，只保留在格子的照片需要 Canvas.Image。
        delete preview.image
      }
    }
    const photosById = new Map(state.photos.map((photo) => [photo.id, photo]))
    const tray = [...occupied.keys(), ...state.spares.map(({ photoId }) => photoId)].map((id) => {
      const slot = occupied.get(id) ?? -1
      const photo = photosById.get(id)!
      return { id, src: page.previews.get(id)?.path ?? '', slot, label: slot < 0 ? '备选' : `第 ${slot + 1} 格`, w: photo.w, h: photo.h }
    })
    const selected = state.selected ?? -1
    const frame = state.slots[selected]
    const missing = collageStore.missing
    const busy = state.generating || page.choosing || page.saving
    const { activeTool } = this.data
    const needsPhoto = activeTool === 'photos' || (activeTool === 'frame' && !cross)
    const unavailable = [...occupied.keys()].some((id) => page.previews.get(id) === null || page.previews.get(id)?.decodeFailed)
    this.setData({
      activeTool: needsPhoto && !tray.length ? 'template' : activeTool,
      templateId: state.templateId, templateName: collageStore.template.name, selected, hasFrame: !!frame,
      zoom: Math.round((frame?.zoom ?? 1) * 100), angle: frame?.angle ?? 0,
      isCross: !!cross, junctionX: Math.round(state.junction.x * 100), junctionY: Math.round(state.junction.y * 100),
      width, height, previewWidth: Math.min(650, 548 * width / height), maxPreviewWidth: 41 * width / height,
      tray, full: state.photos.length >= MAX_COLLAGE_PHOTOS,
      ratioIndex: RATIOS.findIndex(({ value }) => value === state.ratio),
      margin: state.margin, gap: state.gap, caption: state.caption, look: state.look, paper: state.paper,
      longEdge: state.longEdge, format: state.format, result: state.result,
      missing, busy, generating: state.generating, saving: page.saving, canGenerate: page.workReady && !busy && missing === 0,
      previewError: unavailable ? '有照片无法预览，可移除后重新选择。' : '',
    })
    this.schedulePreview()
    void this.preparePreviews()
  },

  refreshFilters() {
    const { groupFilter, countFilter } = collageStore.state
    this.setData({ groupFilter, countFilter, cards: visibleCards(groupFilter, countFilter) })
  },

  switchTool(event: WechatMiniprogram.BaseEvent) {
    const { tool } = event.currentTarget.dataset
    if (!this.data.busy && TOOLS.some(({ value }) => value === tool)) this.setData({ activeTool: tool })
  },

  schedulePreview() {
    const page = this.collagePage
    const canvas = page?.canvas
    if (!page?.visible || !canvas || page.frame !== undefined) return
    page.frame = canvas.requestAnimationFrame(() => {
      page.frame = undefined
      if (page.visible && this.collagePage === page) {
        drawPreview(canvas, collageStore.plan(), collageStore.state, (id) => page.previews.get(id)?.image, page.example)
      }
    })
  },

  async preparePreviews() {
    const page = this.collagePage
    const canvas = page?.canvas
    if (!page || !canvas || page.preparing) return
    page.preparing = true
    try {
      while (page.visible && page.workReady && !collageStore.state.generating && !page.saving) {
        const photos = collageStore.state.photos
        const visible = new Set(collageStore.state.slots.map((slot) => slot?.photoId))
        const photo = photos.find(({ id }) => {
          const preview = page.previews.get(id)
          return visible.has(id) && (preview === undefined || (preview && !preview.image && !preview.decodeFailed))
        }) ?? photos.find(({ id }) => !page.previews.has(id))
        if (!photo) return

        const isCurrent = () => this.collagePage === page && page.visible && page.workReady && collageStore.state.photos.includes(photo)
        let preview = page.previews.get(photo.id)
        try {
          if (preview === undefined) {
            const path = await makePreviewPhoto(photo, isCurrent)
            if (!path) continue
            if (!isCurrent()) {
              releaseTempFile(path)
              continue
            }
            preview = { path }
            page.previews.set(photo.id, preview)
          }
          if (preview && visible.has(photo.id)) {
            const image = await loadImage(canvas, preview.path)
            if (isCurrent() && collageStore.state.slots.some((slot) => slot?.photoId === photo.id)) preview.image = image
          }
        } catch {
          if (!isCurrent()) continue
          if (preview) preview.decodeFailed = true
          else page.previews.set(photo.id, null)
        }
        this.refresh()
      }
    } finally {
      page.preparing = false
    }
  },

  changeGroup(event: WechatMiniprogram.BaseEvent) {
    collageStore.setFilters(String(event.currentTarget.dataset.group ?? ''), collageStore.state.countFilter)
    this.refreshFilters()
  },

  changeCount(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    collageStore.setFilters(collageStore.state.groupFilter, Number(event.detail.value))
    this.refreshFilters()
  },

  resetFilters() {
    collageStore.setFilters('', 0)
    this.refreshFilters()
  },

  changeTemplate(event: WechatMiniprogram.BaseEvent) {
    collageStore.setTemplate(String(event.currentTarget.dataset.id))
    this.refreshAfterEdit()
  },

  touchPreviewStart(event: WechatMiniprogram.TouchEvent) {
    const page = this.collagePage
    if (!page?.visible || this.data.busy || this.data.result) return
    page.gesture = undefined
    if (event.touches.length !== 1) return
    const { identifier, clientX, clientY } = event.touches[0]
    const gesture: Gesture = { id: identifier, x: clientX, y: clientY, moved: false, ended: false }
    page.gesture = gesture
    selectPageNode(this, '#collage-touch').boundingClientRect((rect) => {
      if (!page.visible || page.gesture !== gesture) return
      if (!rect?.width || !rect.height) {
        page.gesture = undefined
        return
      }
      const sheet = collageStore.plan()
      const scaleX = rect.width / sheet.width
      const scaleY = rect.height / sheet.height
      const x = clientX - rect.left
      const y = clientY - rect.top
      const { cross } = sheet
      if (cross && Math.hypot(x - cross.x * scaleX, y - cross.y * scaleY) <= 12) {
        gesture.target = { kind: 'junction', width: cross.width * scaleX, height: cross.height * scaleY }
      } else {
        const index = cellAt(sheet, x / scaleX, y / scaleY)
        if (index < 0) {
          page.gesture = undefined
          return
        }
        const { w, h } = sheet.cells[index]
        gesture.target = { kind: 'photo', index, width: w * scaleX, height: h * scaleY }
        collageStore.select(index)
        this.refresh()
      }
      if (gesture.ended) this.finishPreviewTouch(gesture)
    }).exec()
  },

  touchPreviewMove(event: WechatMiniprogram.TouchEvent) {
    const page = this.collagePage
    const gesture = page?.gesture
    if (!page || !gesture || this.data.busy) return
    const [touch] = event.touches
    if (event.touches.length !== 1 || touch.identifier !== gesture.id) {
      page.gesture = undefined
      return
    }
    const dx = touch.clientX - gesture.x
    const dy = touch.clientY - gesture.y
    if (!gesture.moved && Math.hypot(dx, dy) < 3) return
    gesture.moved = true
    const target = gesture.target
    if (!target) return
    gesture.x = touch.clientX
    gesture.y = touch.clientY
    if (target.kind === 'junction') {
      const { x, y } = collageStore.state.junction
      collageStore.setJunction(x + dx / target.width, y + dy / target.height)
      const adjusted = collageStore.state.junction
      this.setData({ junctionX: Math.round(adjusted.x * 100), junctionY: Math.round(adjusted.y * 100) })
    } else {
      collageStore.nudge(dx / target.width, dy / target.height)
    }
    this.schedulePreview()
  },

  touchPreviewEnd(event: WechatMiniprogram.TouchEvent) {
    const gesture = this.collagePage?.gesture
    if (!gesture || !event.changedTouches.some(({ identifier }) => identifier === gesture.id)) return
    gesture.ended = true
    if (gesture.target) this.finishPreviewTouch(gesture)
  },

  touchPreviewCancel() {
    if (this.collagePage) this.collagePage.gesture = undefined
  },

  finishPreviewTouch(gesture: Gesture) {
    this.touchPreviewCancel()
    const target = gesture.target
    if (target?.kind !== 'photo' || gesture.moved) return
    if (!collageStore.state.slots[target.index]) {
      const auto = !this.data.tray.length && this.data.templateId === 'auto'
      void this.choosePhotos(auto ? null : target.index)
    } else if (this.data.activeTool !== 'photos') {
      this.setData({ activeTool: 'frame' })
    }
  },

  addPhotos() {
    return this.choosePhotos()
  },

  async choosePhotos(target: number | null = null) {
    const page = this.collagePage
    if (!page?.visible || this.data.busy) return
    const remaining = MAX_COLLAGE_PHOTOS - collageStore.state.photos.length
    if (remaining < 1) {
      this.setData({ photoError: '素材栏最多 24 张，请先移除照片。' })
      return
    }
    page.choosing = true
    this.setData({ photoError: '', saved: false })
    this.refresh()
    try {
      const files = await chooseImages(target === null ? remaining : 1, ['album'])
      if (this.collagePage === page) collageStore.add(files, target)
      else for (const path of new Set(files.map((file) => file.path))) releaseTempFile(path)
    } catch (error) {
      if (this.collagePage === page) {
        this.setData({ photoError: error instanceof Error ? error.message : '无法选择照片，请重试。' })
      }
    } finally {
      if (this.collagePage === page) {
        page.choosing = false
        this.refresh()
      }
    }
  },

  usePhoto(event: WechatMiniprogram.BaseEvent) {
    const { selected, slots } = collageStore.state
    const empty = slots.indexOf(null)
    collageStore.fillSlot(selected ?? Math.max(0, empty), String(event.currentTarget.dataset.id))
    this.refreshAfterEdit()
  },

  removePhoto() {
    const { selected, slots } = collageStore.state
    const frame = selected === null ? null : slots[selected]
    if (frame) collageStore.removePhoto(frame.photoId)
    this.setData({ photoError: '' })
    this.refreshAfterEdit()
  },

  changeZoom(event: WechatMiniprogram.SliderChange) {
    collageStore.setZoom(event.detail.value / 100)
    this.refreshAfterEdit()
  },

  changeAngle(event: WechatMiniprogram.SliderChange) {
    collageStore.setAngle(event.detail.value)
    this.refreshAfterEdit()
  },

  rotate(event: WechatMiniprogram.BaseEvent) {
    collageStore.rotate90(Number(event.currentTarget.dataset.direction) < 0 ? -1 : 1)
    this.refreshAfterEdit()
  },

  resetFrame() {
    collageStore.resetFrame()
    this.refreshAfterEdit()
  },

  changeJunction(event: WechatMiniprogram.SliderChange) {
    const { x, y } = collageStore.state.junction
    const ratio = event.detail.value / 100
    if (event.currentTarget.dataset.axis === 'x') collageStore.setJunction(ratio, y)
    else collageStore.setJunction(x, ratio)
    this.refreshAfterEdit()
  },

  centerJunction() {
    collageStore.centerJunction()
    this.refreshAfterEdit()
  },

  changeLook(event: WechatMiniprogram.BaseEvent) {
    collageStore.setLook(event.currentTarget.dataset.look as PaperLook)
    this.setData({ paper: collageStore.state.paper, paperError: '' })
    this.refreshAfterEdit()
  },

  changePaper(event: WechatMiniprogram.Input) {
    const ok = collageStore.setPaper(event.detail.value)
    this.setData({ paperError: ok ? '' : '请输入 3 位或 6 位色号，例如 #FFFFFF。' })
    this.refreshAfterEdit()
  },

  changeRatio(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const option = RATIOS[Number(event.detail.value)]
    if (option) collageStore.setRatio(option.value)
    this.refreshAfterEdit()
  },

  changeMargin(event: WechatMiniprogram.SliderChange) {
    collageStore.setMargin(event.detail.value)
    this.refreshAfterEdit()
  },

  changeGap(event: WechatMiniprogram.SliderChange) {
    collageStore.setGap(event.detail.value / 2)
    this.refreshAfterEdit()
  },

  changeCaption(event: WechatMiniprogram.Input) {
    collageStore.setCaption(event.detail.value)
    this.refreshAfterEdit()
  },

  changeFormat(event: WechatMiniprogram.BaseEvent) {
    const { format } = event.currentTarget.dataset
    if (format === 'jpg' || format === 'png') collageStore.setFormat(format)
    this.refreshAfterEdit()
  },

  changeLongEdge(event: WechatMiniprogram.BaseEvent) {
    const longEdge = Number(event.currentTarget.dataset.edge)
    if (longEdge === 1080 || longEdge === 2160) collageStore.setLongEdge(longEdge)
    this.refreshAfterEdit()
  },

  refreshAfterEdit() {
    this.setData({ exportError: '', saved: false })
    this.refresh()
  },

  async generate() {
    const page = this.collagePage
    if (!page?.visible || !this.data.canGenerate) return
    this.setData({ exportError: '', saveError: '', saved: false })
    try {
      const pending = collageStore.generate()
      this.refresh()
      await pending
    } catch (error) {
      if (this.collagePage === page) {
        this.setData({ exportError: error instanceof Error ? error.message : '无法生成拼图，请重试。' })
      }
    } finally {
      if (this.collagePage === page) this.refresh()
    }
  },

  backFromCheck() {
    if (this.collagePage?.saving) return
    collageStore.clearResult()
    this.refresh()
  },

  async saveResult() {
    const page = this.collagePage
    if (!page?.visible || page.saving || !collageStore.state.result) return
    page.saving = true
    this.setData({ saveError: '' })
    this.refresh()
    try {
      const outcome = await collageStore.save()
      if (this.collagePage !== page) return
      if (outcome === 'saved') {
        collageStore.clearResult()
        this.setData({ saved: true })
      } else if (outcome === 'denied') {
        this.setData({ saveError: '请开启相册权限后再保存。' })
      }
    } catch (error) {
      if (this.collagePage === page) {
        this.setData({ saveError: error instanceof Error ? error.message : '无法保存拼图，请重试。' })
      }
    } finally {
      if (this.collagePage === page) {
        page.saving = false
        this.refresh()
      }
    }
  },
})
