export type Fit = 'contain' | 'cover'

export interface Geometry {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}

export function geometry(
  sw: number, sh: number, tw: number, th: number, fit: Fit, x = 0.5, y = 0.5,
): Geometry {
  // Same crop and scale calculations as the desktop exporter.
  if (fit === 'cover') {
    const scale = Math.max(tw / sw, th / sh)
    const cw = tw / scale
    const ch = th / scale
    return { sx: (sw - cw) * x, sy: (sh - ch) * y, sw: cw, sh: ch, dx: 0, dy: 0, dw: tw, dh: th }
  }

  const scale = Math.min(tw / sw, th / sh)
  const dw = sw * scale
  const dh = sh * scale
  return { sx: 0, sy: 0, sw, sh, dx: (tw - dw) / 2, dy: (th - dh) / 2, dw, dh }
}

export const SIZE_PRESETS = [
  { id: 'original', label: '保持原图' },
  { id: '295x413', w: 295, h: 413 },
  { id: '413x579', w: 413, h: 579 },
  { id: '480x640', w: 480, h: 640 },
] as const

export function validateSize(w: number, h: number): string | null {
  if (!Number.isInteger(w) || !Number.isInteger(h) ||
      w < 1 || h < 1 || w > 16384 || h > 16384 || w * h > 16_000_000) {
    return '宽高须为 1–16384 的整数，总像素不超过 1600 万。'
  }
  return null
}

export function lockedPair(changed: 'w' | 'h', value: number, ratio: number): number {
  return Math.max(1, Math.round(changed === 'w' ? value / ratio : value * ratio))
}
