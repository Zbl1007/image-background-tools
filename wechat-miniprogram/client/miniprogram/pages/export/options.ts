import { colorName } from '../../core/color'
import { geometry } from '../../core/fit'
import { PHOTO_SPECS, describeSpec, parseRequirements, type PhotoSpec } from '../../core/photo-spec'
import { planPrint } from '../../core/print-layout'
import type { ExportDraft } from './store'

type Size = Pick<PhotoSpec, 'width' | 'height'>

export function sizePresets(photo: Size | null) {
  const presets = PHOTO_SPECS.map(({ id, label }) => ({ id, label }))
  if (photo) presets.unshift({ id: 'original', label: `工作图 · ${photo.width} × ${photo.height}` })
  return [...presets, { id: 'custom', label: '自定义像素' }]
}

export function readRequirements(input: string) {
  const parsed = parseRequirements(input)
  if (parsed.fromCode) return { ...parsed, summary: describeSpec(parsed.values) }
  const { values } = parsed
  const parts = []
  if (values.width && values.height) {
    parts.push(`${values.width} × ${values.height} px`)
    const preset = PHOTO_SPECS.find(item => item.width === values.width && item.height === values.height)
    if (preset) {
      values.fit = preset.fit
      parts.push(preset.fit === 'cover' ? '裁剪填满' : '完整保留')
    }
  }
  if (values.format) parts.push(values.format.toUpperCase())
  if (values.color) parts.push(colorName(values.color))
  if (values.minKB) parts.push(`≥ ${values.minKB} KB`)
  if (values.limitKB) parts.push(`≤ ${values.limitKB} KB`)
  return { ...parsed, summary: parts.join(' · ') }
}

export function batchChoices({ width, height, color }: ExportDraft, masked: boolean, current: string) {
  const sizes = [{ width, height }, ...PHOTO_SPECS.filter(item => item.width !== width || item.height !== height)]
  const colors = masked ? [...new Set([color ?? current, '#FFFFFF', '#438EDB', '#D94646'])] : [current]
  return {
    sizes: sizes.map(({ width, height }, index) => ({ width, height, selected: index === 0, label: `${width} × ${height}` })),
    colors: colors.map((hex, index) => ({ hex, selected: index === 0, label: masked ? colorName(hex) : '原照' })),
  }
}

export function printDetails({ width, height, fit, cropX, cropY }: ExportDraft, source: Size) {
  try {
    const { tiles } = planPrint(width, height)
    const { sw, sh, dw, dh } = geometry(source.width, source.height, width, height, fit, cropX, cropY)
    const mm = (px: number) => (px / 300 * 25.4).toFixed(1)
    return {
      printSummary: `每张 ${mm(width)} × ${mm(height)} mm · 可排 ${tiles.length} 张`,
      enlarged: sw < dw - 0.01 || sh < dh - 0.01,
      printError: '',
    }
  } catch (error) {
    return { printSummary: '', enlarged: false, printError: error instanceof Error ? error.message : '请检查冲印尺寸。' }
  }
}
