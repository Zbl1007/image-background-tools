import { observeThumbnails } from '../../services/pdf-images'
import { PdfBook, type PdfBookState } from './book'
import { isPending, pdfStore, type PdfState } from './store'

const modes = [{ value: 'pages', label: '每页一图' }, { value: 'long', label: '合并长图' }]
const formats = [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPG' }]
const resolutions = [150, 200, 300]
const papers = [
  { value: 'portrait', label: 'A4 竖向' }, { value: 'landscape', label: 'A4 横向' }, { value: 'image', label: '跟随图片' },
]

function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`
  return `${(bytes / 1_000_000).toFixed(2)} MB`
}

interface PdfPage {
  visible: boolean
  editing: boolean
  canvasReady: boolean
  loadingThumbnails: boolean
  gallery: string
  visibleThumbnails: Set<number>
  observer?: WechatMiniprogram.IntersectionObserver
  unsubscribe?: () => void
}

Page({
  data: {
    ...pdfStore.state, modes, formats, resolutions,
    busy: false, converting: false, hasResults: false, showResults: false, batchComplete: false,
    formatLabel: '', totalSize: '', pageSizes: [] as string[],
    composing: false, papers, book: null as PdfBookState | null, bookSize: '',
  },
  pdfPage: undefined as PdfPage | undefined,
  pdfBook: undefined as PdfBook | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/pdf/index',
    }
  },

  onLoad() {
    const page: PdfPage = {
      visible: false, editing: false, canvasReady: false, loadingThumbnails: false,
      gallery: '', visibleThumbnails: new Set(),
    }
    this.pdfPage = page
    this.pdfBook = new PdfBook((book) => {
      this.setData({ book, bookSize: book.result ? fileSize(book.result.bytes) : '' })
    })
    this.setData({ book: this.pdfBook.state })
    page.unsubscribe = pdfStore.subscribe((state) => this.showState(state))
  },

  onShow() {
    const page = this.pdfPage
    if (!page) return
    page.visible = true
    pdfStore.resume()
    this.showState(pdfStore.state)
  },

  onHide() {
    const page = this.pdfPage
    if (!page) return
    page.visible = false
    page.canvasReady = false
    this.stopObserving(page)
    pdfStore.pause()
  },

  onUnload() {
    const page = this.pdfPage
    this.pdfPage = undefined
    this.pdfBook?.dispose()
    this.pdfBook = undefined
    if (page) {
      this.stopObserving(page)
      page.unsubscribe?.()
    }
    void pdfStore.reset()
  },

  onCanvasReady() {
    const page = this.pdfPage
    if (!page) return
    page.canvasReady = true
    void this.prepareThumbnails()
  },

  showState(state: PdfState) {
    const page = this.pdfPage
    if (!page?.visible) return
    const converting = isPending(state.job?.status)
    const hasResults = !converting && !state.cancelling && (!!state.results.length || !!state.long)
    if (!hasResults) page.editing = false
    const showResults = hasResults && !page.editing
    const gallery = showResults && !this.data.composing ? `${state.job?.id}:${state.results.length}:${!!state.long}` : ''
    if (page.gallery !== gallery) {
      this.stopObserving(page)
      page.gallery = gallery
    }
    this.setData({
      ...state, converting, hasResults, showResults,
      busy: state.choosing || state.starting || converting || state.cancelling || !!state.imageAction,
      batchComplete: state.saving !== null && state.saving.done === state.saving.total,
      formatLabel: state.format === 'jpeg' ? 'JPG' : 'PNG',
      totalSize: fileSize(state.long?.bytes ?? state.results.reduce((total, image) => total + image.bytes, 0)),
      pageSizes: state.results.map((image) => fileSize(image.bytes)),
    }, () => {
      if (!gallery || page.gallery !== gallery || !page.visible || this.pdfPage !== page || page.observer) return
      page.observer = observeThumbnails(this, (number, visible) => {
        if (!page.visible || page.gallery !== gallery || this.pdfPage !== page) return
        if (visible) page.visibleThumbnails.add(number)
        else page.visibleThumbnails.delete(number)
        void this.prepareThumbnails()
      })
    })
    void this.prepareThumbnails()
  },

  stopObserving(page: PdfPage) {
    page.observer?.disconnect()
    page.observer = undefined
    page.gallery = ''
    page.visibleThumbnails.clear()
  },

  async prepareThumbnails() {
    const page = this.pdfPage
    if (!page || page.loadingThumbnails) return
    page.loadingThumbnails = true
    try {
      while (this.pdfPage === page && page.visible && page.canvasReady && !pdfStore.state.imageAction) {
        const next = page.visibleThumbnails.values().next()
        if (next.done) return
        page.visibleThumbnails.delete(next.value)
        // Page numbers start at 1. The long image uses 0 in its preview button.
        await pdfStore.loadThumbnail(next.value === 0 ? undefined : next.value)
      }
    } finally {
      page.loadingThumbnails = false
    }
  },

  choosePdf() { void pdfStore.choose() },
  setDirection(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.book?.busy || this.data.needsPassword || this.data.picker) return
    this.setData({ composing: event.currentTarget.dataset.value === 'compose' }, () => this.showState(pdfStore.state))
  },
  addPhotos() { void this.pdfBook?.add() },
  selectPhoto(event: WechatMiniprogram.BaseEvent) { this.pdfBook?.select(Number(event.currentTarget.dataset.index)) },
  movePhoto(event: WechatMiniprogram.BaseEvent) { this.pdfBook?.move(Number(event.currentTarget.dataset.step)) },
  rotatePhoto() { this.pdfBook?.rotate() },
  removePhoto() { this.pdfBook?.remove() },
  clearPhotos() { this.pdfBook?.clear() },
  changePaper(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'portrait' || value === 'landscape' || value === 'image') this.pdfBook?.setPaper(value)
  },
  generatePdf() { void this.pdfBook?.generate() },
  openBook() { void this.pdfBook?.open() },
  shareBook() { void this.pdfBook?.share() },
  reset() { void pdfStore.reset() },
  toggleSettings() {
    if (!this.pdfPage || !this.data.hasResults || this.data.busy) return
    this.pdfPage.editing = !this.pdfPage.editing
    this.showState(pdfStore.state)
  },
  unlockPdf(event: WechatMiniprogram.FormSubmit) {
    const { password } = event.detail.value
    if (typeof password === 'string') void pdfStore.unlock(password)
  },
  stopScroll() {},

  changeMode(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'pages' || value === 'long') void pdfStore.setOptions({ mode: value })
  },
  changeFormat(event: WechatMiniprogram.BaseEvent) {
    const { value } = event.currentTarget.dataset
    if (value === 'png' || value === 'jpeg') void pdfStore.setOptions({ format: value })
  },
  changeDpi(event: WechatMiniprogram.BaseEvent) {
    const value = Number(event.currentTarget.dataset.value)
    if (value === 150 || value === 200 || value === 300) void pdfStore.setOptions({ dpi: value })
  },
  changeWidth(event: WechatMiniprogram.Input) {
    void pdfStore.setOptions({ width: Number(event.detail.value) })
  },
  changeGap(event: WechatMiniprogram.Input) {
    void pdfStore.setOptions({ gap: Number(event.detail.value) })
  },
  selectAllPages() { void pdfStore.setOptions({ range: null }) },
  openPagePicker() { pdfStore.openPagePicker() },
  movePageGroup(event: WechatMiniprogram.BaseEvent) { pdfStore.movePageGroup(Number(event.currentTarget.dataset.step)) },
  togglePage(event: WechatMiniprogram.BaseEvent) { pdfStore.togglePage(Number(event.currentTarget.dataset.page)) },
  clearPickedPages() { pdfStore.clearPickedPages() },
  applyPickedPages() { pdfStore.applyPickedPages() },
  closePagePicker() { pdfStore.closePagePicker() },
  selectPageRange() {
    if (pdfStore.state.range === null) void pdfStore.setOptions({ range: '' })
  },
  changeRange(event: WechatMiniprogram.Input) {
    void pdfStore.setOptions({ range: event.detail.value })
  },
  applySuggestedWidth() { void pdfStore.applySuggestedWidth() },
  start() { void pdfStore.start() },
  cancel() { void pdfStore.cancel() },

  preview(event: WechatMiniprogram.BaseEvent) {
    const page = Number(event.currentTarget.dataset.page)
    void pdfStore.preview(page === 0 ? undefined : page)
  },
  saveOne(event: WechatMiniprogram.BaseEvent) {
    void pdfStore.saveOne(Number(event.currentTarget.dataset.page))
  },
  saveAll() { void pdfStore.saveAll() },
  saveLong() { void pdfStore.saveLong() },
  shareLong() { void pdfStore.shareLong() },
  sharePage(event: WechatMiniprogram.BaseEvent) { void pdfStore.sharePage(Number(event.currentTarget.dataset.page)) },
})
