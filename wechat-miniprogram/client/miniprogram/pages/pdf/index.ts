import { observeThumbnails } from '../../services/pdf-images'
import { isPending, pdfStore, type PdfState } from './store'

const modes = [{ value: 'pages', label: '每页一图' }, { value: 'long', label: '合并长图' }]
const formats = [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPG' }]
const resolutions = [150, 200, 300]

interface PdfPage {
  visible: boolean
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
    busy: false, converting: false, showResults: false, batchComplete: false,
  },
  pdfPage: undefined as PdfPage | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/pdf/index',
    }
  },

  onLoad() {
    const page: PdfPage = {
      visible: false, canvasReady: false, loadingThumbnails: false, gallery: '', visibleThumbnails: new Set(),
    }
    this.pdfPage = page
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
    const showResults = !converting && !state.cancelling && (!!state.results.length || !!state.long)
    const gallery = showResults ? `${state.job?.id}:${state.results.length}:${!!state.long}` : ''
    if (page.gallery !== gallery) {
      this.stopObserving(page)
      page.gallery = gallery
    }
    this.setData({
      ...state, converting, showResults,
      busy: state.choosing || state.starting || converting || state.cancelling || !!state.imageAction,
      batchComplete: state.saving !== null && state.saving.done === state.saving.total,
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
  reset() { void pdfStore.reset() },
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
})
