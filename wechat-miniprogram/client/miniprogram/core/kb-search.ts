export type Encoder = (quality: number) => Promise<{ path: string; size: number }>

export interface EncodeResult {
  path: string
  size: number
  quality: number | null
  ok: boolean
  reason?: string
}

export async function encodeWithin(
  encode: Encoder,
  format: 'jpg' | 'png',
  limitBytes: number | null,
  onStep?: (i: number) => void,
  minBytes = 0,
): Promise<EncodeResult> {
  let hi = 0.98
  const full = await encode(hi)
  if (limitBytes === null || full.size <= limitBytes) {
    return { ...full, quality: format === 'jpg' ? hi : null, ok: true }
  }

  const limitKB = (limitBytes / 1000).toFixed(1)
  if (format === 'png') {
    return { ...full, quality: null, ok: false, reason: `PNG 无损格式超过 ${limitKB} KB，可改选 JPG 或减少像素。` }
  }

  let lo = 0.10
  let best = await encode(lo)
  let bestQuality = lo
  if (best.size > limitBytes) {
    return { ...best, quality: lo, ok: false, reason: `JPG 在最低画质下仍超过 ${limitKB} KB，请减少像素后重试。` }
  }

  for (let step = 1; step <= 10; step++) {
    onStep?.(step)
    const quality = (lo + hi) / 2
    const candidate = await encode(quality)
    if (candidate.size <= limitBytes) {
      // A JPEG encoder may produce fewer bytes at the next quality. Keep
      // an earlier valid file in that case, while still searching upward.
      if (candidate.size >= minBytes || best.size < minBytes) {
        best = candidate
        bestQuality = quality
      }
      lo = quality
    } else {
      hi = quality
    }
  }
  return { ...best, quality: bestQuality, ok: true }
}
