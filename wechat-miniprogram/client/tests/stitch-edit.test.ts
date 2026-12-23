import {
  captureRows, detectSeams, findSeam, maskRect, measureStrip, projectMask, sampleSize,
} from '../miniprogram/core/stitch-edit'
import { STITCH_LIMITS } from '../miniprogram/core/stitch-plan'

const screen = { width: 1080, height: 2400 }
const strip = Array(10).fill(screen)

test('finds the largest safe width and the fewest balanced segments while keeping the full preview', () => {
  const plan = measureStrip(strip, 1080, 0, STITCH_LIMITS)
  expect(plan).toMatchObject({ width: 1080, height: 24000, overflow: true, suggestedWidth: 675 })
  expect(plan.heights).toEqual(Array(10).fill(2400))
  expect(plan.segments).toEqual([{ start: 0, end: 5, height: 12000 }, { start: 5, end: 10, height: 12000 }])
  expect(measureStrip(strip, 675, 0, STITCH_LIMITS)).toMatchObject({ overflow: false, height: 15000, segments: [] })
  expect(measureStrip(strip, 676, 0, STITCH_LIMITS).overflow).toBe(true)
  const desktop = { ...STITCH_LIMITS, maxImages: 50, maxWidth: 8192, maxHeight: 32760, maxPixels: 32_000_000 }
  expect(measureStrip(strip, 1080, 0, desktop)).toMatchObject({ overflow: false, height: 24000 })
})

test('rechecks segment pixel counts, integer row rounding, gaps and impossible single rows', () => {
  const cropped = Array(4).fill({ width: 1280, height: 6500, top: 1400, bottom: 100 })
  expect(measureStrip(cropped, 1280, 100, STITCH_LIMITS).segments).toEqual([
    { start: 0, end: 2, height: 10100 }, { start: 2, end: 4, height: 10100 },
  ])
  expect(measureStrip([{ width: 1280, height: 12501 }], 1280, 0, STITCH_LIMITS))
    .toMatchObject({ overflow: true, suggestedWidth: 1279, segments: [] })
  expect(measureStrip([{ width: 1, height: 15500 }], 5, 0, STITCH_LIMITS))
    .toMatchObject({ overflow: true, suggestedWidth: null, segments: [] })
  expect(() => measureStrip([{ ...screen, top: 2400 }], 640, 0, STITCH_LIMITS)).toThrow('裁切')
  expect(() => measureStrip([{ ...screen, bottom: -1 }], 640, 0, STITCH_LIMITS)).toThrow('裁切')
  expect(() => measureStrip([{ ...screen, top: 0.5 }], 640, 0, STITCH_LIMITS)).toThrow('裁切')
})

test('reverse drags clip to the visible source, then project outwards to cover whole output pixels', () => {
  const source = { width: 100, height: 200, top: 20, bottom: 30 }
  const mask = maskRect(source, { x: 1.2, y: 0.7 }, { x: 0.25, y: -0.2 })!
  expect(mask).toEqual({ x: 25, y: 20, width: 75, height: 105 })
  expect(projectMask(source, mask, 51, 77)).toEqual({ x: 12, y: 0, width: 39, height: 54 })
  expect(projectMask({ ...source, top: 50 }, mask, 100, 120)).toEqual({ x: 25, y: 0, width: 75, height: 75 })
  expect(projectMask({ ...source, top: 150 }, mask, 100, 20)).toBeNull()
  expect(maskRect(source, { x: 0, y: 0 }, { x: -1, y: 1 })).toBeNull()
})

const image = { width: 360, height: 700 }
function sampledPixels(gray: (x: number, y: number) => number, source = image) {
  const { width, height } = sampleSize(source)
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = gray(x, y)
      rgba.set([value, value, value, 255], 4 * (y * width + x))
    }
  }
  return captureRows(source, rgba)
}

function sample(offset: number, kind = 'chat', source = image) {
  const { width, height } = sampleSize(source)
  return sampledPixels((x, y) => {
    const fixed = y < 80 || y >= height - 75
    const row = fixed ? y : y + offset
    if (kind === 'flat') return 240
    if (kind === 'stripes') return row % 12 < 6 ? 0 : 255
    if (kind === 'changing' && (y < 20 || x === width - 1)) return offset % 255
    const ink = Math.sin(row * 82521 + x * 237.1) * 87323
    return fixed || (row % 54 < 22 && x < 0.7 * width) ? Math.abs(ink) % 230 : 244
  }, source)
}

test('locates the same message once between fixed toolbars, despite a changing status bar and scrollbar', () => {
  for (const delta of [79, 276, 389]) {
    const seam = findSeam(sample(0, 'changing'), sample(delta, 'changing'))!
    expect(seam.top + seam.bottom).toBe(image.height - delta)
    expect(seam.top).toBeGreaterThan(80)
    expect(seam.bottom).toBeGreaterThan(75)
  }
})

test('leaves blank, duplicate, ambiguous, reversed, unrelated and different resolution pairs untouched', () => {
  const first = sample(0)
  expect(findSeam(first, first)).toBeNull()
  expect(findSeam(sample(0, 'flat'), sample(243, 'flat'))).toBeNull()
  expect(findSeam(sample(0, 'stripes'), sample(79, 'stripes'))).toBeNull()
  expect(findSeam(first, sample(-291))).toBeNull()
  expect(findSeam(first, sample(2563))).toBeNull()
  expect(findSeam(first, sample(200, 'chat', { width: 361, height: 700 }))).toBeNull()
})

function receipt(second: boolean, amount: 'separate' | 'changed digit' | 'same') {
  const photoTop = second ? 120 : 360
  const amountTop = second && amount === 'separate' ? 90 : photoTop + 180
  return sampledPixels((x, y) => {
    const row = y - photoTop
    if (row >= 0 && row < 150 && x >= 7 && x < 39) return Math.abs(8121 * Math.sin(row * 132 + x * 123)) % 184
    if (y >= amountTop && y < amountTop + 10 && x >= 12 && x < 19) {
      return second && amount !== 'same' && x === 13 ? 10 : 130
    }
    return 244
  })
}

test.each(['separate', 'changed digit'] as const)('a large shared photo cannot hide a conflicting amount (%s)', amount => {
  expect(findSeam(receipt(false, amount), receipt(true, amount))).toBeNull()
})

test('a shared photo with the same amount still matches the actual scroll distance', () => {
  const seam = findSeam(receipt(false, 'same'), receipt(true, 'same'))!
  expect(seam.bottom + seam.top).toBe(image.height - 240)
})

test('compares identical sparse screenshots even when downsampling would skip most content', () => {
  const sparse = () => sampledPixels((x, y) => {
    const row = y - (y >= 450 ? 450 : 220)
    if (row < 0 || row >= 8 || x < 10 || x >= 36) return 244
    return row % 2 ? 140 : 40
  })
  expect(findSeam(sparse(), sparse())).toBeNull()
})

test.each(['stripes', 'texture'])('rejects a repeated pattern with an equally good reverse alignment (%s)', pattern => {
  const repeated = (scroll: number) => sampledPixels((x, y) => {
    if (y < 64 || y >= 620) return 0
    const row = (y + 240 + scroll) % 240
    if (pattern === 'texture') return Math.abs(Math.sin(row * 321.357 + x * 43.949) * 19872) % 200
    if (row % 25 < 8) return 255
    return row < 115 ? 0 : 150
  })
  expect(findSeam(repeated(0), repeated(-10))).toBeNull()
})

test('horizontal stripes alone provide too little information even with one apparent scroll distance', () => {
  const stripes = (scroll: number) => sampledPixels((_, y) => Math.abs(Math.sin((y + scroll) * 321.357) * 19872) % 200)
  expect(findSeam(stripes(0), stripes(230))).toBeNull()
})

test('reads each neighboring screenshot once in order, preserving both outer bars and at least one row', async () => {
  const items = [0, 220, 570, 790].map((offset) => ({ ...image, offset }))
  const reads: number[] = []
  const result = await detectSeams(items, async (item) => {
    reads.push(item.offset)
    return sample(item.offset)
  })
  expect(reads).toEqual([0, 220, 570, 790])
  expect(result!.matched).toBe(3)
  expect(result!.crops[0].top).toBe(0)
  expect(result!.crops[3].bottom).toBe(0)
  const heights = result!.crops.map(({ top, bottom }) => 700 - top - bottom)
  expect(Math.min(...heights)).toBeGreaterThan(0)
  expect(heights.reduce((sum, h) => sum + h, 0)).toBe(1490)
})
