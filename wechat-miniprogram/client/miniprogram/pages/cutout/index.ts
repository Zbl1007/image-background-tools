import { hexToRgb } from '../../core/color'
import { boxBlur, composite } from '../../core/mask'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { chooseImages, prepareUpload, type ChosenImage } from '../../services/media'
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
  unsubscribe?: () => void
}

const STAGE_RATIO = 4 / 5
const PREVIEW_PERCENT = 92
const modes = [
  { value: 'result', label: '效果' },
  { value: 'transparent', label: '透明' },
  { value: 'original', label: '原图' },
] as const

function renderMaskPreview(
  photo: Photo, maskPath: string, feather: CutoutState['feather'], color: string | null,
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
    composite(pixels.data, boxBlur(mask, width, height, feather), color === null ? null : hexToRgb(color))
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
    previewWidth: 0,
    previewHeight: 0,
    modes,
  },
  cutoutPage: undefined as CutoutPage | undefined,

  onShareAppMessage() {
    return {
      title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
      path: '/pages/cutout/index',
    }
  },

  onLoad() {
    const page: CutoutPage = { visible: false, canvasReady: false }
    this.cutoutPage = page
    page.unsubscribe = cutoutStore.subscribe((state) => this.showState(state))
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
    if (!page.preview?.file) page.preview = undefined
    cutoutStore.pause()
  },

  onUnload() {
    const page = this.cutoutPage
    this.cutoutPage = undefined
    page?.unsubscribe?.()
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
    if (!this.cutoutPage?.visible) return
    this.setData({ ...state, busy: cutoutStore.busy })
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
      if (this.cutoutPage === page) void cutoutStore.setPhoto(photo)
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

  async updatePreview({ photo, maskPath, view, feather, color }: CutoutState) {
    const page = this.cutoutPage
    if (!page?.visible || !photo) return

    const mask = view === 'original' ? null : maskPath
    if (mask && !page.canvasReady) return

    const background = view === 'result' ? color : null
    const key = mask ? JSON.stringify([photo.path, mask, feather, background]) : photo.path
    if (page.preview?.key === key) return

    const previousFile = page.preview?.file
    const preview: Preview = { key }
    page.preview = preview
    const photoRatio = photo.width / photo.height
    this.setData({
      previewPath: mask ? '' : photo.path,
      previewError: '',
      previewWidth: PREVIEW_PERCENT * Math.min(1, photoRatio / STAGE_RATIO),
      previewHeight: PREVIEW_PERCENT * Math.min(1, STAGE_RATIO / photoRatio),
    })
    if (previousFile) releaseTempFile(previousFile)
    if (!mask) return

    const isCurrent = () => this.cutoutPage === page && page.visible && page.preview === preview
    try {
      const encoded = await renderMaskPreview(photo, mask, feather, background, isCurrent)
      if (!encoded) return
      if (!isCurrent()) {
        releaseTempFile(encoded.path)
        return
      }
      preview.file = encoded.path
      this.setData({ previewPath: encoded.path })
    } catch (error) {
      if (isCurrent()) {
        this.setData({ previewError: error instanceof Error ? error.message : '无法生成预览，请重试。' })
      }
    }
  },
})
