import { boxBlur, composite } from '../../core/mask'
import { orientedSize } from '../../core/orientation'
import { decodeSpec, describeSpec, type PhotoSpec } from '../../core/photo-spec'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { chooseImages, prepareUpload, type ChosenImage } from '../../services/media'
import { getQuota } from '../../services/quota'
import { releaseTempFile } from '../../services/temp-files'
import { cutoutStore, type CutoutState } from './store'

type Photo = NonNullable<CutoutState['photo']>

interface Preview {
  key: string
  file?: string
}

interface CutoutPage {
  visible: boolean
  canvasReady: boolean
  selected?: ChosenImage
  preview?: Preview
  pending?: Preview
  offered?: PhotoSpec
  lastCode?: string
  onAppShow?: (options: WechatMiniprogram.LaunchOptionsApp | WechatMiniprogram.GeneralCallbackResult) => void
  quotaRequest?: object
  quotaRevision: number
  unsubscribe?: () => void
}

// Local examples belong to the preview only. Neither file enters the upload or export store.
const sample = { path: '/assets/portrait.jpg', width: 640, height: 800 }
const sampleMask = '/assets/portrait-mask.png'
const previewHeightVh = 42
const resultHeightVh = 36
const modes = [
  { value: 'compare', label: '对比' },
  { value: 'result', label: '效果' },
  { value: 'transparent', label: '透明' },
  { value: 'original', label: '原图' },
] as const

function renderMaskPreview(
  photo: Photo, maskPath: string, feather: CutoutState['feather'],
  isCurrent: () => boolean,
) {
  const { path, width, height } = photo
  return withWorkCanvas(width, height, async (canvas) => {
    if (!isCurrent()) return
    const [image, maskImage] = await Promise.all([loadImage(canvas, path), loadImage(canvas, maskPath)])
    if (!isCurrent()) return
    if (maskImage.width !== width || maskImage.height !== height) {
      throw new Error('蒙版尺寸与照片不一致，请重新抠图。')
    }

    const ctx = canvas.getContext('2d')
    ctx.drawImage(maskImage, 0, 0, width, height)
    const maskPixels = ctx.getImageData(0, 0, width, height).data
    const mask = new Uint8ClampedArray(width * height)
    // The server returns opaque grayscale PNGs, so intensity is in the RGB channels.
    for (let i = 0; i < mask.length; i++) mask[i] = maskPixels[i * 4]

    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const pixels = ctx.getImageData(0, 0, width, height)
    // Keep a single transparent foreground. Moving the divider or trying another
    // background only changes the layers in WXML, never the original pixels.
    composite(pixels.data, boxBlur(mask, width, height, feather), null)
    ctx.putImageData(pixels, 0, 0)
    return encodeCanvas(canvas, 'png')
  })
}

Page({
  data: {
    ...cutoutStore.state,
    busy: false,
    choosing: false,
    selectionError: '',
    previewError: '',
    previewPath: '',
    source: sample,
    previewWidth: 520,
    maxPreviewWidth: previewHeightVh * sample.width / sample.height,
    split: 36,
    maskDetails: '',
    offeredSpec: '',
    acceptedSpec: '',
    specError: '',
    quotaText: '',
    checkingQuota: false,
    shutter: 0,
    modes,
  },
  cutoutPage: undefined as CutoutPage | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/cutout/index',
      imageUrl: '/assets/portrait.jpg',
    }
  },

  onLoad(options = {} as Record<string, string | undefined>) {
    const page: CutoutPage = { visible: false, canvasReady: false, quotaRevision: cutoutStore.state.quotaRevision }
    this.cutoutPage = page
    page.onAppShow = (launch) => {
      if ('path' in launch && launch.path === 'pages/cutout/index') this.offerSpec(launch.query?.spec)
    }
    wx.onAppShow(page.onAppShow)
    this.offerSpec(options.spec)
    page.unsubscribe = cutoutStore.subscribe((state) => this.showState(state))
  },

  offerSpec(code?: string) {
    const page = this.cutoutPage
    if (!page || code === undefined || code === page.lastCode) return
    page.lastCode = code
    const spec = decodeSpec(code)
    page.offered = spec ?? undefined
    this.setData({ offeredSpec: spec ? describeSpec(spec) : '', specError: spec ? '' : '规格链接无效，请重新获取。' })
  },

  acceptSpec() {
    const spec = this.cutoutPage?.offered
    if (!spec) return
    cutoutStore.acceptSpec(spec)
    this.dismissSpec()
  },

  dismissSpec() {
    if (this.cutoutPage) this.cutoutPage.offered = undefined
    this.setData({ offeredSpec: '', specError: '' })
  },

  onShow() {
    const page = this.cutoutPage
    if (!page) return
    page.visible = true
    cutoutStore.resume()
    this.showState(cutoutStore.state)
    void this.prepareSelectedPhoto()
  },

  onHide() {
    const page = this.cutoutPage
    if (!page) return
    page.visible = false
    page.canvasReady = false
    page.pending = undefined
    cutoutStore.pause()
  },

  onUnload() {
    const page = this.cutoutPage
    this.cutoutPage = undefined
    page?.unsubscribe?.()
    if (page?.onAppShow) wx.offAppShow(page.onAppShow)
    if (page?.preview?.file) releaseTempFile(page.preview.file)
    if (page?.selected) releaseTempFile(page.selected.path)
    void cutoutStore.setPhoto(null)
  },

  onCanvasReady() {
    const page = this.cutoutPage
    if (!page) return
    page.canvasReady = true
    void this.prepareSelectedPhoto()
    void this.updatePreview(cutoutStore.state)
  },

  showState(state: CutoutState) {
    const page = this.cutoutPage
    if (!page?.visible) return
    const info = state.maskInfo
    const maskDetails = info ? `蒙版 ${(info.bytes / 1000).toFixed(1)} KB · ${(info.elapsedMs / 1000).toFixed(1)} 秒` : ''
    const busy = cutoutStore.busy
    const finished = this.data.busy && !busy && !!state.maskPath && state.maskPath !== this.data.maskPath
    if (finished) this.setData({ shutter: this.data.shutter + 1 })
    this.setData({ ...state, busy, maskDetails, acceptedSpec: state.spec ? describeSpec(state.spec) : '' })
    if (page.quotaRevision !== state.quotaRevision) {
      page.quotaRevision = state.quotaRevision
      void this.refreshQuota()
    }
    void this.updatePreview(state)
  },

  choosePhoto() {
    return this.selectPhoto('album')
  },

  takePhoto() {
    return this.selectPhoto('camera')
  },

  async selectPhoto(source: 'album' | 'camera') {
    const page = this.cutoutPage
    if (!page || this.data.choosing) return

    this.setData({ choosing: true, selectionError: '' })
    try {
      const [selected] = await chooseImages(1, [source])
      if (this.cutoutPage !== page) {
        if (selected) releaseTempFile(selected.path)
        return
      }
      if (selected) {
        // The system picker can return before the page's work canvas is registered again.
        page.selected = selected
        void this.prepareSelectedPhoto()
        return
      }
    } catch (error) {
      if (this.cutoutPage === page) {
        this.setData({ selectionError: error instanceof Error ? error.message : '无法选择照片，请重试。' })
      }
    }
    if (this.cutoutPage === page) this.setData({ choosing: false })
  },

  async prepareSelectedPhoto() {
    const page = this.cutoutPage
    if (!page?.visible || !page.canvasReady || !page.selected) return

    const selected = page.selected
    page.selected = undefined
    try {
      const photo = await prepareUpload(selected)
      const original = orientedSize(selected.width, selected.height, selected.orientation)
      if (this.cutoutPage === page) void cutoutStore.setPhoto({ ...photo, original })
      else releaseTempFile(photo.path)
    } catch (error) {
      if (this.cutoutPage === page) {
        if (!page.visible || !page.canvasReady) page.selected = selected
        else this.setData({ selectionError: error instanceof Error ? error.message : '无法处理照片，请重新选择。' })
      }
    } finally {
      if (page.selected !== selected) {
        releaseTempFile(selected.path)
        if (this.cutoutPage === page) this.setData({ choosing: false })
      }
    }
  },

  submitCutout() {
    if (!this.data.choosing) return cutoutStore.submit()
  },

  retryCutout() {
    cutoutStore.retry()
  },

  async refreshQuota() {
    const page = this.cutoutPage
    if (!page) return
    const request = {}
    page.quotaRequest = request
    this.setData({ checkingQuota: true, quotaText: '' })
    let quotaText = ''
    try {
      const { cutout } = await getQuota()
      quotaText = `今日还可抠图 ${Math.max(0, cutout.limit - cutout.used)} 次`
    } catch {
      // Quota information is optional. A failed lookup cannot block a photo edit.
    }
    if (this.cutoutPage === page && page.quotaRequest === request) {
      this.setData({ quotaText, checkingQuota: false })
    }
  },

  cancelCutout() {
    return cutoutStore.cancel()
  },

  changeColor(event: WechatMiniprogram.CustomEvent<{ hex: string }>) {
    cutoutStore.setColor(event.detail.hex)
  },

  changeFeather(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
    const radius = event.detail.value
    if (radius === 0 || radius === 1 || radius === 2 || radius === 3) cutoutStore.setFeather(radius)
  },

  changeView(event: WechatMiniprogram.BaseEvent) {
    const mode = modes.find(({ value }) => value === event.currentTarget.dataset.view)
    if (mode) cutoutStore.setView(mode.value)
  },

  changeSplit(event: WechatMiniprogram.SliderChange) {
    this.setData({ split: event.detail.value })
  },

  async updatePreview({ photo, maskPath, feather }: CutoutState) {
    const page = this.cutoutPage
    if (!page?.visible) return

    const source = photo ?? sample
    const mask = photo ? maskPath : sampleMask
    if (mask && !page.canvasReady) return

    const key = JSON.stringify([source.path, mask, feather])
    if (page.pending?.key === key) return
    page.pending = undefined
    if (page.preview?.key === key) {
      if (this.data.previewError) this.setData({ previewError: '' })
      return
    }

    // Keep the last foreground on screen while a new feather radius renders.
    const samePhoto = this.data.source.path === source.path
    if (!samePhoto || !mask) {
      if (page.preview?.file) releaseTempFile(page.preview.file)
      page.preview = undefined
    }
    const photoRatio = source.width / source.height
    this.setData({
      source,
      previewPath: mask ? page.preview?.file ?? '' : source.path,
      previewError: '',
      previewWidth: Math.min(662, 650 * photoRatio),
      maxPreviewWidth: (photo && mask ? resultHeightVh : previewHeightVh) * photoRatio,
      split: samePhoto ? this.data.split : 36,
    })
    if (!mask) {
      page.preview = { key }
      return
    }

    const request = { key }
    page.pending = request
    const isCurrent = () => this.cutoutPage === page && page.visible && page.pending === request
    try {
      const encoded = await renderMaskPreview(source, mask, feather, isCurrent)
      if (!encoded) return
      if (!isCurrent()) {
        releaseTempFile(encoded.path)
        return
      }
      const previousFile = page.preview?.file
      page.preview = { key, file: encoded.path }
      this.setData({ previewPath: encoded.path })
      if (previousFile && previousFile !== encoded.path) releaseTempFile(previousFile)
    } catch (error) {
      if (isCurrent()) {
        this.setData({ previewError: error instanceof Error ? error.message : '无法生成预览，请重试。' })
      }
    } finally {
      if (page.pending === request) page.pending = undefined
    }
  },
})
