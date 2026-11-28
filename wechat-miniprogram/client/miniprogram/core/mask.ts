export function boxBlur(
  mask: Uint8ClampedArray, w: number, h: number, radius: 0 | 1 | 2 | 3,
): Uint8ClampedArray {
  if (radius === 0) return mask.slice()

  const windowSize = 2 * radius + 1
  const area = windowSize * windowSize
  // Keep the horizontal sums as integers and round once after the vertical pass.
  const horizontal = new Uint16Array(mask.length)
  const result = new Uint8ClampedArray(mask.length)

  // Clamp each window to the image edges by repeating the nearest border pixel.
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let offset = -radius; offset <= radius; offset++) {
      sum += mask[row + Math.max(0, Math.min(w - 1, offset))]
    }
    for (let x = 0; x < w; x++) {
      horizontal[row + x] = sum
      sum += mask[row + Math.min(w - 1, x + radius + 1)] - mask[row + Math.max(0, x - radius)]
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let offset = -radius; offset <= radius; offset++) {
      sum += horizontal[Math.max(0, Math.min(h - 1, offset)) * w + x]
    }
    for (let y = 0; y < h; y++) {
      result[y * w + x] = Math.round(sum / area)
      sum += horizontal[Math.min(h - 1, y + radius + 1) * w + x] - horizontal[Math.max(0, y - radius) * w + x]
    }
  }
  return result
}

export function composite(
  rgba: Uint8ClampedArray, mask: Uint8ClampedArray, background: [number, number, number] | null,
): void {
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4
    const alpha = rgba[offset + 3] * mask[i] / 255
    if (background === null) {
      rgba[offset + 3] = alpha
    } else {
      const opacity = alpha / 255
      const backgroundWeight = 1 - opacity
      rgba[offset] = rgba[offset] * opacity + background[0] * backgroundWeight
      rgba[offset + 1] = rgba[offset + 1] * opacity + background[1] * backgroundWeight
      rgba[offset + 2] = rgba[offset + 2] * opacity + background[2] * backgroundWeight
      rgba[offset + 3] = 255
    }
  }
}
