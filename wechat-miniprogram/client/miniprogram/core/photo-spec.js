// Pixel presets are editable starting points. The application notice takes precedence.
export const PHOTO_SPECS = [
  ['一寸', 295, 413], ['二寸', 413, 579], ['四比三竖照', 480, 640],
  ['小一寸', 260, 378], ['大一寸', 390, 567], ['小二寸', 413, 531], ['方形头像', 600, 600],
].map(([name, width, height]) => ({
  id: `${width}x${height}`, label: `${name} · ${width} × ${height}`, width, height,
  format: 'jpg', fit: 'cover', minKB: null, limitKB: null, color: null,
}))

const backgrounds = { 白: '#FFFFFF', 红: '#D94646', 蓝: '#438EDB' }

export function validateKB(minKB, limitKB) {
  const valid = value => value === null || (Number.isInteger(value) && value >= 1 && value <= 100000)
  if (!valid(minKB)) return '文件大小下限须为 1–100000 的整数 KB。'
  if (!valid(limitKB)) return '文件大小上限须为 1–100000 的整数 KB。'
  if (minKB !== null && limitKB !== null && minKB > limitKB) return '文件大小下限不能超过上限。'
  return null
}

export function checkBytes(bytes, minKB, limitKB) {
  const error = validateKB(minKB, limitKB)
  if (error) return error
  if (!Number.isSafeInteger(bytes) || bytes < 1) return '生成文件为空或大小异常，请重新生成。'
  if (minKB !== null && bytes < minKB * 1000) return `文件小于 ${minKB} KB 下限，请提高像素或调整大小要求。`
  if (limitKB !== null && bytes > limitKB * 1000) return `文件超过 ${limitKB} KB 上限，请减小像素或调整大小要求。`
  return null
}

function validDimensions(width, height) {
  return [width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 16384)
    && width * height <= 16000000
}

export function encodeSpec({ width, height, format, minKB, limitKB, color, fit }) {
  if (!validDimensions(width, height) || !['jpg', 'png'].includes(format) || !['cover', 'contain'].includes(fit)
      || validateKB(minKB, limitKB) || (color !== null && (typeof color !== 'string' || !/^#[A-Fa-f0-9]{6}$/.test(color)))) {
    throw new Error('规格无效，请检查像素、底色和大小要求。分享规格最多支持 1600 万像素。')
  }
  return [1, width, height, format, minKB ?? 0, limitKB ?? 0, fit, color ? color.slice(1).toUpperCase() : 'none'].join('.')
}

export function decodeSpec(code) {
  if (typeof code !== 'string' || code.length > 64) return null
  const fields = code.split('.')
  if (fields.length !== 8 || fields[0] !== '1') return null
  const [, width, height, format, min, max, fit, color] = fields
  const spec = {
    width: Number(width), height: Number(height), format, fit,
    minKB: min === '0' ? null : Number(min), limitKB: max === '0' ? null : Number(max),
    color: color === 'none' ? null : `#${color}`,
  }
  try {
    // Accept the canonical representation only, including the number of fields.
    return encodeSpec(spec) === code ? spec : null
  } catch {
    return null
  }
}

export function describeSpec({ width, height, format, minKB, limitKB, fit, color }) {
  const parts = [`${width} × ${height} px`, format.toUpperCase()]
  if (minKB && limitKB) parts.push(`${minKB}–${limitKB} KB`)
  else if (limitKB) parts.push(`≤ ${limitKB} KB`)
  else if (minKB) parts.push(`≥ ${minKB} KB`)
  if (color) {
    const name = Object.keys(backgrounds).find(key => backgrounds[key] === color)
    parts.push(name ? `${name}底` : color)
  }
  parts.push(fit === 'cover' ? '裁剪填满' : '完整保留')
  return parts.join(' · ')
}

function singleChoice(candidates, field, warnings) {
  const distinct = [...new Set(candidates)]
  if (distinct.length > 1) warnings.push(`检测到多个${field}，请手动选择。`)
  else return distinct[0]
}

function readDimensions(text, values, warnings) {
  const sizes = []
  const pair = /(?:^|[^\d.])(\d+)\s*(?:PX|像素)?\s*[X×*乘]\s*(\d+)\s*(PX|像素|MM|CM|毫米|厘米|英寸)?(?![\d.])/g
  for (const match of text.matchAll(pair)) {
    if (match[3] && !['PX','像素'].includes(match[3])) {
      warnings.push('请以像素为单位填写宽高。')
    } else sizes.push(`${match[1]}x${match[2]}`)
  }
  const axes = { 宽: [], 高: [] }
  for (const [, axis, number, unit] of text.matchAll(/([宽高])度?\s*[为:=]?\s*(\d+)\s*(PX|像素|MM|CM|毫米|厘米|英寸)?(?![\d.])/g)) {
    if (!unit || ['PX', '像素'].includes(unit)) axes[axis].push(number)
  }
  const w = singleChoice(axes.宽, '宽度', warnings)
  const h = singleChoice(axes.高, '高度', warnings)
  if (w && h) sizes.push(`${w}x${h}`)
  const size = singleChoice(sizes, '尺寸', warnings)
  if (!size) return
  const [width, height] = size.split('x').map(Number)
  if (validDimensions(width, height)) Object.assign(values, {width, height})
  else warnings.push('像素尺寸超出可用范围，请手动填写。')
}

function readLimits(text, values, warnings) {
  const minima = [], maxima = []
  const rest = text.replace(/(^|[^\d.])(\d+)\s*(?:KB?)?\s*[-~—–至到]\s*(\d+)\s*KB?(?![A-Z])/g,
    (_, before, low, high) => {
      minima.push(Number(low))
      maxima.push(Number(high))
      return before
    })
  // Only inclusive integer KB limits are representable in a photo spec.
  const lower = /不(?:能|得)?(?:小于|低于|少于)|至少|最小|下限|大于等于|>=|≥/
  const upper = /不(?:能|得)?(?:超过|大于|高于|多于)|至多|最大|上限|小于等于|<=|≤/
  const strict = /大于|小于|超过|低于|高于|少于|多于|[<>]/
  const quantity = /\s*[:为]?\s*(\d+(?:\.\d+)?)\s*KB?(?![A-Z])\s*(以上|起|以内|以下)?/
  const amount = new RegExp(`(?:(${lower.source})|${upper.source}|(${strict.source}))?${quantity.source}`, 'g')
  let hasStrictLimit = false
  for (const [, minimum, exclusive, number, suffix] of rest.matchAll(amount)) {
    if (exclusive) {
      hasStrictLimit = true
      continue
    }
    const list = minimum || suffix === '以上' || suffix === '起' ? minima : maxima
    list.push(Number(number))
  }
  if (hasStrictLimit) warnings.push('严格大于或小于的限制请手动核对并填写，当前 KB 上下限包含边界值。')
  const min = singleChoice(minima, '文件下限', warnings)
  const max = singleChoice(maxima, '文件上限', warnings)
  const error = validateKB(min ?? null, max ?? null)
  if (error) return error
  if (min !== undefined) values.minKB = min
  if (max !== undefined) values.limitKB = max
  return null
}

export function parseRequirements(input) {
  const values = {}, warnings = []
  if (typeof input !== 'string' || input.length > 2000) return { values, warnings: ['请粘贴 2000 字以内的报名要求。'], blocked: true }
  // A damaged width or height must not turn a shared code into a lone JPG/PNG request.
  const raw = input.trim()
  const fields = raw.split('.')
  const hasCodeField = fields.some(field => /^(?:jpe?g|png|cover|contain)$/i.test(field))
  if (fields.length >= 4 && (hasCodeField || /^\d+\.\d+\.\d+\.[\w.]*$/.test(raw))) {
    const spec = decodeSpec(raw)
    if (spec) return { values: spec, warnings, fromCode: true }
    return { values, warnings: ['规格码无效，请重新获取。'], blocked: true }
  }
  const text = input.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ')
  readDimensions(text, values, warnings)
  const limitError = readLimits(text, values, warnings)
  const formats = Array.from(text.matchAll(/(?:^|[^A-Z])(JPE?G|PNG)(?![A-Z])/g), m => m[1] === 'PNG' ? 'png' : 'jpg')
  const format = singleChoice(formats, '格式', warnings)
  if (format) values.format = format
  const colors = Array.from(text.matchAll(/#[A-F0-9]{6}(?![A-F0-9])/g), match => match[0])
  for (const [, before, after] of text.matchAll(/([白蓝红])色?(?:底|背景)|(?:背景|底色)色?\s*[:为]?\s*([白蓝红])/g)) {
    colors.push(backgrounds[before || after])
  }
  const color = singleChoice(colors, '底色', warnings)
  if (color) values.color = color
  if (limitError) return { values, warnings: [...warnings, limitError], blocked: true }
  if (!Object.keys(values).length && !warnings.length) warnings.push('未识别出明确要求，请手动填写。')
  return {values, warnings}
}
