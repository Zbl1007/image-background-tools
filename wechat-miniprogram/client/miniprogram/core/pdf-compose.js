// Shared by the desktop workbench and the mini program. Inputs use upright image dimensions.
const POINTS_PER_MM = 72 / 25.4
const MAX_PDF_BYTES = 40_000_000
export const MAX_PDF_IMAGES = 20

export function formatPdfRange(pages) {
  const ordered = [...new Set(pages)].sort((a, b) => a - b)
  const parts = []
  for (let i = 0; i < ordered.length; i++) {
    const start = ordered[i]
    while (ordered[i + 1] === ordered[i] + 1) i++
    parts.push(start === ordered[i] ? String(start) : `${start}-${ordered[i]}`)
  }
  return parts.join(', ')
}

export function rotationMatrix(width, height, rotation) {
  switch (rotation) {
    case 0: return [1, 0, 0, 1, 0, 0]
    case 90: return [0, 1, -1, 0, height, 0]
    case 180: return [-1, 0, 0, -1, width, height]
    case 270: return [0, -1, 1, 0, 0, width]
    default: throw new Error('旋转角度须为 90° 的整数倍。')
  }
}

export function pdfPageLayout(width, height, paper, rotation) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('图片尺寸无效，请重新选择。')
  const swapped = rotation === 90 || rotation === 270
  const imageWidth = swapped ? height : width
  const imageHeight = swapped ? width : height
  const longest = Math.max(width, height)
  const scale = Math.min(1, 2480 / longest)
  const pixelWidth = Math.max(1, Math.round(imageWidth * scale))
  const pixelHeight = Math.max(1, Math.round(imageHeight * scale))
  const edge = 297 * POINTS_PER_MM
  const paperWidth = paper === 'image' ? edge * imageWidth / longest : paper === 'landscape' ? edge : 210 * POINTS_PER_MM
  const paperHeight = paper === 'image' ? edge * imageHeight / longest : paper === 'landscape' ? 210 * POINTS_PER_MM : edge
  const border = 10 * POINTS_PER_MM
  const fit = Math.min((paperWidth - 2 * border) / imageWidth, (paperHeight - 2 * border) / imageHeight)
  const drawWidth = paper === 'image' ? paperWidth : imageWidth * fit
  const drawHeight = paper === 'image' ? paperHeight : imageHeight * fit
  return {
    imageWidth, imageHeight, pixelWidth, pixelHeight, paperWidth, paperHeight, drawWidth, drawHeight,
    drawX: (paperWidth - drawWidth) / 2, drawY: (paperHeight - drawHeight) / 2,
  }
}

// All PDF scaffolding is ASCII. JPEG data remains binary, so stream lengths and
// cross references are measured in bytes even on platforms without TextEncoder.
export const composePdf = async (images, paper, encode) => {
  if (images.length < 1 || images.length > MAX_PDF_IMAGES) throw new Error('请选择 1–20 张图片。')
  const chunks = []
  const offsets = []
  let length = 0
  function append(bytes) {
    length += bytes.length
    if (length > MAX_PDF_BYTES) throw new Error('PDF 超过 40 MB，请减少图片后重试。')
    chunks.push(bytes)
  }
  function text(value) {
    const bytes = new Uint8Array(value.length)
    for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i)
    append(bytes)
  }
  function object(body) {
    offsets.push(length)
    text(`${offsets.length} 0 obj\n${body}\n`)
  }
  function stream(dictionary, bytes) {
    object(`<< ${dictionary} /Length ${bytes.length} >>\nstream`)
    append(bytes)
    text('\nendstream\nendobj\n')
  }

  text('%PDF-1.4\n%\xff\xff\xff\xff\n')
  object('<< /Type /Catalog /Pages 2 0 R >>\nendobj')
  const kids = images.map((_, i) => `${3 + i * 3} 0 R`).join(' ')
  object(`<< /Type /Pages /Count ${images.length} /Kids [${kids}] >>\nendobj`)
  for (const [index, item] of images.entries()) {
    const plan = pdfPageLayout(item.width, item.height, paper, item.rotation)
    const jpeg = await encode(item, plan, index)
    if (jpeg[0] !== 255 || jpeg[1] !== 216) throw new Error(`第 ${index + 1} 页编码失败，请重新生成。`)
    const { paperWidth, paperHeight, pixelWidth, pixelHeight, drawWidth, drawHeight, drawX, drawY } = plan
    const imageId = 4 + index * 3
    object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${paperWidth.toFixed(5)} ${paperHeight.toFixed(5)}] ` +
      `/Resources << /XObject << /Photo ${imageId} 0 R >> >> /Contents ${imageId + 1} 0 R >>\nendobj`)
    stream(`/Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} ` +
      '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', jpeg)
    const matrix = [drawWidth, 0, 0, drawHeight, drawX, drawY].map(value => value.toFixed(5)).join(' ')
    const commands = `q\n${matrix} cm\n/Photo Do\nQ`
    stream('', Uint8Array.from(commands, char => char.charCodeAt(0)))
  }
  const xref = length
  text(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`)
  for (const offset of offsets) text(`${String(offset).padStart(10, '0')} 00000 n \n`)
  text(`trailer\n<< /Root 1 0 R /Size ${offsets.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`)
  const output = new Uint8Array(length)
  let cursor = 0
  for (const chunk of chunks) {
    output.set(chunk, cursor)
    cursor += chunk.length
  }
  return output
}
