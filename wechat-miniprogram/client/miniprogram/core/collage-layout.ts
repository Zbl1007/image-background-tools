// Ported from the desktop collage-layout.js.
type Point = [number, number]

interface Area {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Template {
  id: string
  name: string
  group: string
  ratio: number
  rows?: number[]
  map?: string[]
  widths?: number[]
  heights?: number[]
  footer?: number
  cross?: boolean
  cuts?: Point[]
  areas?: Area[]
}

export interface Cell {
  x: number
  y: number
  w: number
  h: number
  points?: Point[]
}

export interface Layout {
  width: number
  height: number
  unit: number
  pad: number
  footer: number
  cells: Cell[]
  cross?: { x: number; y: number; width: number; height: number }
}

interface LayoutOptions {
  longEdge: number
  ratio: 'template' | number
  margin: number
  gap: number
  caption: boolean
  junction?: { x: number; y: number }
}

export interface PhotoState {
  w: number
  h: number
  angle: number
  zoom: number
  offsetX: number
  offsetY: number
}

export interface PathCtx {
  beginPath(): void
  rect(x: number, y: number, w: number, h: number): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  closePath(): void
}

// Repeated letters describe one spanning photo. The first occurrence fixes its slot order.
// Slanted layouts describe the horizontal position of each divider at the top and bottom.
const groups: Record<string, Omit<Template, 'group'>[]> = {
  '朋友圈': [
    { id: 'auto', name: '按张数排版', ratio: 1 },
    { id: 'grid4', name: '方形四宫格', ratio: 1, rows: [2, 2] },
    { id: 'grid9', name: '经典九宫格', ratio: 1, rows: [3, 3, 3] },
    { id: 'stack', name: '上下两幕', ratio: 3 / 4, rows: [1, 1] },
    { id: 'weekend', name: '周末三格', ratio: 1, map: ['AA', 'BC'], heights: [3, 2] },
    { id: 'diary', name: '五格手记', ratio: 1, rows: [2, 3] },
    { id: 'timeline', name: '一周小记', ratio: 3 / 4, rows: [3, 1, 3] },
  ],
  '影棚写真': [
    { id: 'instant', name: '拍立得留白', ratio: 4 / 5, rows: [1], footer: 0.16 },
    { id: 'duo', name: '双联肖像', ratio: 4 / 3, rows: [2] },
    { id: 'cover', name: '主角三联', ratio: 4 / 3, map: ['AB', 'AC'], widths: [62, 38] },
    { id: 'strip', name: '四连拍', ratio: 1 / 3, rows: [1, 1, 1, 1] },
    { id: 'expressions', name: '表情三连', ratio: 3 / 2, rows: [3] },
    { id: 'portrait-notes', name: '肖像与花絮', ratio: 4 / 3, map: ['AB', 'AC', 'AD'], widths: [7, 3] },
    { id: 'six-proofs', name: '双条六连拍', ratio: 2 / 3, rows: [2, 2, 2] },
    { id: 'contact', name: '八格样片', ratio: 4 / 3, rows: [4, 4] },
  ],
  '旅行画报': [
    { id: 'postcard', name: '风景明信片', ratio: 3 / 2, map: ['A', 'B'], heights: [7, 3], footer: 0.09 },
    { id: 'horizon', name: '风景与细节', ratio: 3 / 4, map: ['AAA', 'BCD'], heights: [2, 1] },
    { id: 'spread', name: '跨页五联', ratio: 3 / 2, map: ['ABB', 'ACC', 'ADE'], widths: [3, 1, 1] },
    { id: 'journal', name: '旅行扉页', ratio: 3 / 4, map: ['AAB', 'AAC', 'DEF'] },
    { id: 'street', name: '街景七格', ratio: 4 / 3, map: ['AABC', 'AADE', 'FFGG'] },
    { id: 'panorama', name: '全景八联', ratio: 4 / 3, map: ['AAAA', 'BBCD', 'EFGH'], heights: [3, 2, 2] },
    { id: 'album', name: '横幅九联', ratio: 3 / 4, rows: [4, 1, 4] },
  ],
  '创意拼贴': [
    { id: 'x-split', name: 'X 形交叉四分格', ratio: 1, cross: true },
    { id: 'slant-duo', name: '斜切双联', ratio: 1, cuts: [[0.64, 0.36]] },
    { id: 'slant-trio', name: '倾斜三重奏', ratio: 4 / 3, cuts: [[0.40, 0.23], [0.77, 0.60]] },
    { id: 'accordion', name: '折页四联', ratio: 3 / 2, cuts: [[0.29, 0.18], [0.45, 0.56], [0.82, 0.71]] },
    { id: 'pinwheel', name: '风车五格', ratio: 1, map: ['AAB', 'DEB', 'DCC'] },
    { id: 'steps', name: '阶梯六格', ratio: 1, map: ['AABC', 'DDBC', 'EEFF'] },
    { id: 'patchwork', name: '错落七格', ratio: 1, map: ['ABBC', 'ADDC', 'EFFG'] },
    { id: 'tiles', name: '八格拼布', ratio: 1, map: ['AABC', 'DDBC', 'EFGH'] },
    { id: 'quilt', name: '九格织片', ratio: 1, map: ['AABC', 'DDEC', 'FFEG', 'HHIG'] },
  ],
}

export const TEMPLATES: Template[] = Object.entries(groups).flatMap(([group, entries]) => entries.map((t) => {
  if (t.map) {
    const areas = new Map<string, Area>()
    t.map.forEach((row, y) => [...row].forEach((letter, x) => {
      if (!areas.has(letter)) areas.set(letter, { left: x, top: y, right: x, bottom: y })
      const rect = areas.get(letter)!
      rect.right = Math.max(rect.right, x)
      rect.bottom = y
    }))
    t.areas = Array.from(areas.values())
  }
  return { ...t, group }
}))

const autoRows = [[1], [2], [1, 2], [2, 2], [2, 3], [3, 3], [3, 2, 2], [3, 2, 3], [3, 3, 3]]

export function count(t: Template, n: number): number {
  if (t.id === 'auto') return Math.max(1, Math.min(n, 9))
  if (t.cross) return 4
  if (t.cuts) return t.cuts.length + 1
  return t.areas ? t.areas.length : t.rows!.reduce((sum, cols) => sum + cols, 0)
}

function tracks(length: number, gap: number, size: number, weights: number[] = Array(size).fill(1)) {
  const room = length - gap * (size - 1)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let used = 0
  return weights.map((weight, i) => {
    const start = gap * i + room * used / total
    used += weight
    return { start, end: gap * i + room * used / total }
  })
}

export function traceCell(ctx: PathCtx, cell: Cell): void {
  ctx.beginPath()
  if (!cell.points) ctx.rect(cell.x, cell.y, cell.w, cell.h)
  else {
    const [first, ...rest] = cell.points
    ctx.moveTo(...first)
    for (const point of rest) ctx.lineTo(...point)
    ctx.closePath()
  }
}

// Each triangular slot keeps its base on the paper edge. Move its two diagonal
// sides inward by half the gutter, creating an even gap at any junction position.
function crossCell(a: Point, b: Point, tip: Point, gap: number): Cell {
  const vx = b[0] - a[0]
  const vy = b[1] - a[1]
  const base = Math.hypot(vx, vy)
  const altitude = Math.abs(vx * (tip[1] - a[1]) - vy * (tip[0] - a[0])) / base
  const inset = (point: Point) => gap / 2 * Math.hypot(tip[0] - point[0], tip[1] - point[1]) / altitude
  const left = inset(a)
  const right = inset(b)
  const scale = 1 - (left + right) / base
  const start: Point = [a[0] + vx * left / base, a[1] + vy * left / base]
  const end: Point = [b[0] - vx * right / base, b[1] - vy * right / base]
  const apex: Point = [start[0] + (tip[0] - a[0]) * scale, start[1] + (tip[1] - a[1]) * scale]
  const points = [start, end, apex]
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points }
}

export function clampJunction(v: number): number {
  return Math.max(0.15, Math.min(0.85, v))
}

// Coordinates are expressed in final-image pixels. The preview applies one canvas transform.
export function layout(
  t: Template,
  n: number,
  { longEdge, ratio, margin, gap, caption, junction = { x: 0.5, y: 0.5 } }: LayoutOptions,
): Layout {
  const aspect = ratio === 'template' ? t.ratio : Number(ratio)
  const width = Math.round(longEdge * Math.min(1, aspect))
  const height = Math.round(longEdge / Math.max(1, aspect))
  const unit = Math.min(width, height)
  const pad = Math.round((unit * margin) / 100)
  const space = Math.round((unit * gap) / 100)
  const footer = Math.round(unit * Math.max(t.footer || 0, caption ? 0.115 : 0))
  const w = width - 2 * pad
  const h = height - 2 * pad - footer
  const cells: Cell[] = []

  // Round common edges to avoid one-pixel seams between tiles.
  function cell(left: number, top: number, right: number, bottom: number) {
    const x = Math.round(left) + pad
    const y = Math.round(top) + pad
    cells.push({ x, y, w: Math.round(right) + pad - x, h: Math.round(bottom) + pad - y })
  }

  let cross: Layout['cross']
  if (t.cross) {
    const x = pad + clampJunction(junction.x) * w
    const y = pad + clampJunction(junction.y) * h
    cross = { x, y, width: w, height: h }
    const corners: Point[] = [[pad, pad], [pad + w, pad], [pad + w, pad + h], [pad, pad + h]]
    for (let i = 0; i < 4; i++) cells.push(crossCell(corners[i], corners[(i + 1) % 4], [x, y], space))
  } else if (t.areas) {
    const cols = tracks(w, space, t.map![0].length, t.widths)
    const rows = tracks(h, space, t.map!.length, t.heights)
    for (const r of t.areas) cell(cols[r.left].start, rows[r.top].start, cols[r.right].end, rows[r.bottom].end)
  } else if (t.cuts) {
    // Offset both sides of each shared divider by half the gap, measured perpendicular to it.
    const cuts = t.cuts
    const boundaries = [[0, 0], ...cuts, [1, 1]].map(([top, bottom], i) => ({
      top: top * w,
      bottom: bottom * w,
      inset: i === 0 || i > cuts.length ? 0 : space / 2 * Math.hypot(1, w * (bottom - top) / h),
    }))
    boundaries.slice(1).forEach((right, i) => {
      const left = boundaries[i]
      const points = [[left.top + left.inset, 0], [right.top - right.inset, 0],
        [right.bottom - right.inset, h], [left.bottom + left.inset, h]]
        .map(([x, y]): Point => [pad + Math.round(x), pad + Math.round(y)])
      const xs = points.map(([x]) => x)
      const start = Math.min(...xs)
      cells.push({ x: start, y: pad, w: Math.max(...xs) - start, h, points })
    })
  } else {
    const rows = t.id === 'auto' ? autoRows[count(t, n) - 1] : t.rows!
    const rowHeight = (h - (rows.length - 1) * space) / rows.length
    rows.forEach((cols, row) => {
      const y = row * (rowHeight + space)
      const colWidth = (w - (cols - 1) * space) / cols
      for (let col = 0; col < cols; col++) {
        const x = col * (colWidth + space)
        cell(x, y, x + colWidth, y + rowHeight)
      }
    })
  }
  return { width, height, unit, pad, footer, cells, cross }
}

// Work in output pixels. The same transform places the thumbnail and the original at export.
export function placement(photo: PhotoState, cell: Cell, offsetX = photo.offsetX, offsetY = photo.offsetY) {
  const radians = (photo.angle * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const cover = Math.max(
    (Math.abs(cos) * cell.w + Math.abs(sin) * cell.h) / photo.w,
    (Math.abs(sin) * cell.w + Math.abs(cos) * cell.h) / photo.h,
  )
  const width = photo.w * cover * photo.zoom
  const height = photo.h * cover * photo.zoom
  // Allow paper to show on every side, even at 100%. Keep the cell center over the photo
  // so a large drag cannot lose it. Clamp in the photo's rotated coordinate system.
  const dx = offsetX * cell.w
  const dy = offsetY * cell.h
  const clamp = (value: number, bound: number) => Math.max(-bound, Math.min(bound, value))
  const localX = clamp(cos * dx + sin * dy, width * 0.49)
  const localY = clamp(-sin * dx + cos * dy, height * 0.49)
  return { radians, width, height, dx: cos * localX - sin * localY, dy: sin * localX + cos * localY }
}
