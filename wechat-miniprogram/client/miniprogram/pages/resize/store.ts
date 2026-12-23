import { lockedPair, validateSize } from '../../core/fit'
import { encodeWithin, type EncodeResult } from '../../core/kb-search'
import { orientedSize, orientationTransform } from '../../core/orientation'
import { checkBytes, validateKB, type PhotoSpec } from '../../core/photo-spec'
import { saveToAlbum } from '../../services/album'
import { encodeCanvas, loadImage, withWorkCanvas } from '../../services/canvas'
import { readImageInfo, type ChosenImage } from '../../services/media'
import { releaseTempFile } from '../../services/temp-files'

type Options = Pick<PhotoSpec, 'format' | 'limitKB' | 'minKB'>
type Dimensions = { width: number; height: number }
type Result = EncodeResult & Dimensions & { format: Options['format']; canRetryJpg: boolean }
interface State extends Dimensions, Options {
  original: Dimensions
  path: string
  locked: boolean
  generating: boolean
  saving: boolean
  result: Result | null
}

export class ResizeStore {
  state: State = {
    path: '', original: { width: 0, height: 0 }, width: 0, height: 0, locked: true,
    format: 'jpg', limitKB: 200, minKB: null, generating: false, saving: false, result: null,
  }
  private source?: ChosenImage
  private ratio = 1
  private revision = 0
  private saving?: Result

  get error() {
    const { width, height, minKB, limitKB } = this.state
    return validateSize(width, height) ?? validateKB(minKB, limitKB)
  }

  select(image: ChosenImage) {
    if (this.source && image.path !== this.source.path) releaseTempFile(this.source.path)
    this.source = image
    const original = orientedSize(image.width, image.height, image.orientation)
    Object.assign(this.state, { path: image.path, original, locked: true })
    this.scale(100)
  }

  scale(percent: number) {
    const { width, height } = this.state.original
    this.ratio = width / height
    this.configure({
      width: Math.max(1, Math.round(width * percent / 100)),
      height: Math.max(1, Math.round(height * percent / 100)),
    })
  }

  lock(locked: boolean) {
    if (this.state.locked === locked) return
    this.clear()
    if (locked && !validateSize(this.state.width, this.state.height)) this.ratio = this.state.width / this.state.height
    this.state.locked = locked
  }

  resize(axis: keyof Dimensions, value: number) {
    const next = { [axis]: value }
    if (this.state.locked && value > 0) {
      const width = axis === 'width'
      next[width ? 'height' : 'width'] = lockedPair(width ? 'w' : 'h', value, this.ratio)
    }
    this.configure(next)
  }

  configure(patch: Partial<Options & Dimensions>) {
    this.clear()
    Object.assign(this.state, patch)
  }

  clear() {
    this.revision++
    const { result } = this.state
    if (result && result !== this.saving) releaseTempFile(result.path)
    this.state.result = null
  }

  async generate() {
    const source = this.source
    if (!source || this.state.generating || this.saving) return
    if (this.error) throw new Error(this.error)
    this.clear()
    const revision = this.revision
    const { width, height, original, format, minKB, limitKB } = this.state
    const attempts = new Set<string>()
    this.state.generating = true
    try {
      const output = await withWorkCanvas(width, height, async canvas => {
        try {
          if (revision !== this.revision) return
          const image = await loadImage(canvas, source.path)
          if (revision !== this.revision) return
          const ctx = canvas.getContext('2d')
          if (format === 'jpg') {
            ctx.fillStyle = '#FFFFFF'
            ctx.fillRect(0, 0, width, height)
          }
          ctx.scale(width / original.width, height / original.height)
          ctx.transform(...orientationTransform(source.orientation, source.width, source.height))
          ctx.drawImage(image, 0, 0, source.width, source.height)
          return await encodeWithin(async quality => {
            if (revision !== this.revision) throw new Error('设置已更新。')
            const file = await encodeCanvas(canvas, format, quality)
            attempts.add(file.path)
            return file
          }, format, limitKB === null ? null : limitKB * 1000, undefined, (minKB ?? 0) * 1000)
        } finally {
          canvas.width = canvas.height = 1
        }
      })
      if (!output || revision !== this.revision) return
      const actual = await readImageInfo(output.path)
      if (revision !== this.revision) return
      if (actual.width !== width || actual.height !== height || actual.type !== (format === 'jpg' ? 'jpeg' : 'png')) {
        throw new Error('生成文件的格式或尺寸与设置不符，请重新生成。')
      }
      const reason = output.reason ?? checkBytes(output.size, minKB, limitKB)
      this.state.result = {
        ...output, width, height, format, ok: !reason, reason: reason ?? '',
        canRetryJpg: format === 'png' && limitKB !== null && output.size > limitKB * 1000,
      }
      attempts.delete(output.path)
    } catch (error) {
      if (revision === this.revision) throw error
    } finally {
      for (const path of attempts) releaseTempFile(path)
      this.state.generating = false
    }
  }

  async save() {
    const result = this.state.result
    if (!result?.ok || this.saving) return
    this.saving = result
    this.state.saving = true
    try {
      const outcome = await saveToAlbum(result.path)
      if (outcome === 'saved' && result === this.state.result) this.clear()
      return outcome
    } finally {
      this.saving = undefined
      this.state.saving = false
      if (result !== this.state.result) releaseTempFile(result.path)
    }
  }

  dispose() {
    this.clear()
    if (this.source) releaseTempFile(this.source.path)
    this.source = undefined
  }
}
