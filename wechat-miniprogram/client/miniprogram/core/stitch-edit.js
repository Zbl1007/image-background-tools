// Shared by the offline workbench and the mini program. All coordinates refer
// to the upright source. Segment ranges are zero-based and end-exclusive.
export const MASK_COLOR = '#25282D'

function visibleHeight({ height, top = 0, bottom = 0 }) {
  if (![top, bottom].every(n => Number.isInteger(n) && n >= 0) || top + bottom >= height) {
    throw new Error('裁切行数须为非负整数，每张图片至少保留 1 行。')
  }
  return height - top - bottom
}

export function resetChangedSeams(previous, next) {
  const positions = new Map(previous.map((item, index) => [item.id, index]))
  return next.map((item, i) => {
    const original = positions.get(item.id)
    const top = previous[original - 1]?.id === next[i - 1]?.id ? item.top : 0
    const bottom = previous[original + 1]?.id === next[i + 1]?.id ? item.bottom : 0
    return { ...item, top, bottom }
  })
}

// With at most fifty inputs, a small DP can minimize the number of files and
// then minimize the variance in file heights, without ever slicing an image.
function splitRows(heights, gap, maxHeight) {
  const best = [{ count: 0, cost: 0, start: 0, height: 0 }]
  for (let end = 1; end <= heights.length; end++) {
    let height = -gap
    for (let start = end - 1; start >= 0; start--) {
      height += heights[start] + gap
      if (height > maxHeight) break
      const count = best[start].count + 1
      const cost = best[start].cost + height * height
      const found = best[end]
      if (!found || count < found.count || (count === found.count && cost < found.cost)) {
        best[end] = { count, cost, start, height }
      }
    }
    if (!best[end]) return []
  }
  const segments = []
  for (let end = heights.length; end > 0; end = best[end].start) {
    const { start, height } = best[end]
    segments.unshift({ start, end, height })
  }
  return segments
}

export function measureStrip(items, width, gap, limits) {
  if (!Number.isInteger(width) || width < 1 || width > limits.maxWidth) {
    throw new Error(`输出宽度须为 1–${limits.maxWidth} 的整数像素。`)
  }
  if (!Number.isInteger(gap) || gap < 0 || gap > limits.maxGap) {
    throw new Error(`图片间距须为 0–${limits.maxGap} 的整数像素。`)
  }
  if (!items.length) throw new Error('请至少选择 1 张图片。')
  if (items.length > limits.maxImages) throw new Error(`最多选择 ${limits.maxImages} 张图片。`)
  const sources = items.map(item => {
    if (![item.width, item.height].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error('图片尺寸无效，请重新选择图片。')
    }
    return { width: item.width, height: visibleHeight(item) }
  })
  const rows = w => sources.map(size => Math.max(1, Math.round(size.height * w / size.width)))
  const total = heights => heights.reduce((sum, h) => sum + h, (heights.length - 1) * gap)
  const cap = w => Math.min(limits.maxHeight, Math.floor(limits.maxPixels / w))
  const heights = rows(width)
  const height = total(heights)
  const overflow = height > cap(width)
  let suggestedWidth = null
  let segments = []
  if (overflow) {
    let low = 1, high = width - 1
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      if (total(rows(mid)) <= cap(mid)) {
        suggestedWidth = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    segments = splitRows(heights, gap, cap(width))
  }
  return { width, height, heights, overflow, suggestedWidth, segments }
}

export function maskRect(source, start, end) {
  const clamp = value => Math.min(1, Math.max(0, value))
  const height = visibleHeight(source)
  const x = clamp(Math.min(start.x, end.x)) * source.width
  const y = clamp(Math.min(start.y, end.y)) * height
  const right = clamp(Math.max(start.x, end.x)) * source.width
  const bottom = clamp(Math.max(start.y, end.y)) * height
  if (!(x < right && y < bottom)) return null
  return { x, y: y + (source.top || 0), width: right - x, height: bottom - y }
}

export function projectMask(source, mask, width, height) {
  const top = source.top || 0
  const visible = visibleHeight(source)
  const x = Math.max(0, Math.floor(mask.x * width / source.width))
  const y = Math.max(0, Math.floor((mask.y - top) * height / visible))
  const right = Math.min(width, Math.ceil((mask.x + mask.width) * width / source.width))
  const bottom = Math.min(height, Math.ceil((mask.y + mask.height - top) * height / visible))
  if (x >= right || y >= bottom) return null
  return { x, y, width: right - x, height: bottom - y }
}

// Preview and reel both project the same covered output pixels to percentages.
export function previewPiece(source, masks, width, height) {
  const visible = visibleHeight(source)
  const covers = []
  for (const rect of masks) {
    const mask = projectMask(source, rect, width, height)
    if (!mask) continue
    covers.push({ index: covers.length, left: mask.x * 100 / width, top: mask.y * 100 / height,
      width: mask.width * 100 / width, height: mask.height * 100 / height })
  }
  return { imageTop: -(source.top || 0) * 100 / visible, imageHeight: source.height * 100 / visible, covers }
}

export function sampleSize(source) {
  return { width: Math.min(48, source.width), height: Math.min(4096, source.height) }
}

// Keep vertical resolution for precise seams. Ignore the outside columns so a
// scrollbar or a rounded screen edge cannot dominate the alignment score.
export function captureRows(source, rgba) {
  const { width, height } = sampleSize(source)
  const margin = Math.floor(width * 0.05)
  const columns = width - 2 * margin
  const gray = new Uint8Array(columns * height)
  const texture = new Float32Array(height)
  for (let y = 0; y < height; y++) {
    let variation = 0
    for (let x = 0; x < columns; x++) {
      const index = y * columns + x
      const pos = 4 * (y * width + x + margin)
      const value = (77 * rgba[pos] + 150 * rgba[pos + 1] + 29 * rgba[pos + 2]) >> 8
      gray[index] = value
      // Changes down the page alone can be plain horizontal stripes.
      if (x) variation += Math.abs(value - gray[index - 1])
    }
    texture[y] = variation / columns
  }
  return { width: source.width, height: source.height, columns, rows: height, gray, texture }
}

function rowError(a, b, y, offset) {
  const index = y * a.columns
  const shifted = index + offset * a.columns
  let sum = 0
  for (let x = 0; x < a.columns; x++) sum += Math.abs(a.gray[shifted + x] - b.gray[index + x])
  return sum / a.columns
}

function fixedMargin(a, b, reverse) {
  // A changing clock and navigation gestures can occupy the outermost 5%.
  const bound = Math.floor(a.rows * 0.22)
  let different = 0
  for (let i = Math.floor(a.rows * 0.05); i < bound; i++) {
    const y = reverse ? a.rows - 1 - i : i
    different = rowError(a, b, y, 0) > 3 ? different + 1 : 0
    if (different >= 3) return i - 2 // Compare from the first differing row.
  }
  return bound
}

function alignment(a, b, start, end, offset, stride) {
  let usable = 0, error = 0, close = 0
  const first = start + Math.max(0, -offset)
  const last = end - Math.max(0, offset)
  for (let y = first; y < last; y += stride) {
    // Empty chat background is neither positive nor negative evidence.
    if (Math.max(a.texture[y + offset], b.texture[y]) < 3) continue
    const difference = rowError(a, b, y, offset)
    if (difference <= 6) close++
    error += difference
    usable++
  }
  if (usable < 8 || close < usable * 0.85) return Infinity
  return error / usable
}

// A matching photo can dominate the average while a few rows contain a
// different price or message. Verify even low-texture rows before cropping.
function hasConflictingContent(a, b, start, end, offset) {
  let consecutive = 0
  const shift = offset * a.columns
  for (let y = start; y < end - offset; y++) {
    const row = y * a.columns
    let peak = 0
    for (let x = row; x < row + a.columns; x++) {
      peak = Math.max(peak, Math.abs(a.gray[x + shift] - b.gray[x]))
    }
    consecutive = peak > 32 ? consecutive + 1 : 0
    if (consecutive >= 3) return true
  }
  return false
}

export function findSeam(a, b) {
  if (a.width !== b.width || a.height !== b.height || a.rows < 64 || a.columns < 8) return null
  const start = fixedMargin(a, b, false)
  const end = a.rows - fixedMargin(a, b, true)
  const minimum = Math.max(24, Math.round(a.rows * 0.12))
  const candidates = []
  // A reverse match can reveal a repeated pattern. Verify zero at full
  // resolution so sparse duplicate screenshots cannot lose to a shorter shift.
  const maximum = end - start - minimum
  for (let offset = -maximum; offset <= maximum; offset++) {
    const stride = offset === 0 ? 1 : Math.max(1, Math.floor((end - start - Math.abs(offset)) / 112))
    const score = alignment(a, b, start, end, offset, stride)
    if (score <= 5) candidates.push({ offset, score })
    if (candidates.length > 24) return null // Repeating wallpaper or table.
  }
  if (!candidates.length) return null
  for (const candidate of candidates) {
    candidate.score = alignment(a, b, start, end, candidate.offset, 1)
  }
  candidates.sort((left, right) => left.score - right.score)
  const best = candidates[0]
  if (best.score > 4 || best.offset < Math.max(3, Math.round(a.rows * 0.01))) return null
  if (candidates[1]?.score < best.score * 1.5 + 1.5) return null
  if (hasConflictingContent(a, b, start, end, best.offset)) return null
  const scale = a.height / a.rows
  const delta = Math.round(best.offset * scale)
  const cut = Math.round((start + best.offset + end) * scale / 2)
  return { bottom: a.height - cut, top: cut - delta }
}

export const detectSeams = async (images, read, isCurrent = () => true) => {
  const crops = images.map(() => ({ top: 0, bottom: 0 }))
  let previous = null, matched = 0
  for (let i = 0; i < images.length; i++) {
    if (!isCurrent()) return null
    const image = images[i]
    const sameSize = other => other && image.width === other.width && image.height === other.height
    let current = null
    if (sameSize(images[i - 1]) || sameSize(images[i + 1])) {
      try { current = await read(image, i) } catch { /* Manual cropping is still available. */ }
      if (!isCurrent()) return null
    }
    if (previous && current) {
      const seam = findSeam(previous, current)
      if (seam && seam.bottom + crops[i - 1].top < image.height && seam.top < image.height) {
        crops[i - 1].bottom = seam.bottom
        crops[i].top = seam.top
        matched++
      }
    }
    previous = current
  }
  return { crops, matched }
}
