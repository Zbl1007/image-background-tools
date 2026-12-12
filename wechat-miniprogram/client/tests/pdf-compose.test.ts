import { composePdf, formatPdfRange, pdfPageLayout, rotationMatrix } from '../miniprogram/core/pdf-compose'

const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0x0a, 0x80, 0xff, 0xd9])
const mm = 72 / 25.4

test('converts unordered page drafts to unique, contiguous ranges', () => {
  expect(formatPdfRange([9, 3, 4, 1, 4])).toBe('1, 3-4, 9')
  expect(formatPdfRange([])).toBe('')
})

test('fits white A4 paper with 10 mm margins and preserves smaller native resolutions', () => {
  const plan = pdfPageLayout(640, 480, 'portrait', 0)
  expect(plan.paperWidth).toBeCloseTo(210 * mm)
  expect(plan.paperHeight).toBeCloseTo(297 * mm)
  expect(plan.drawX).toBeCloseTo(10 * mm)
  expect(plan.drawY).toBeCloseTo((297 - 190 * 0.75) / 2 * mm)
  expect(plan.drawWidth).toBeCloseTo(190 * mm)
  expect(plan.drawHeight).toBeCloseTo(190 * 0.75 * mm)
  expect([plan.pixelWidth, plan.pixelHeight]).toEqual([640, 480])
  const landscape = pdfPageLayout(4800, 3200, 'landscape', 90)
  expect(landscape.paperWidth).toBeCloseTo(297 * mm)
  expect(landscape.paperHeight).toBeCloseTo(210 * mm)
  expect(landscape.drawY).toBeCloseTo(10 * mm)
  expect([landscape.pixelWidth, landscape.pixelHeight]).toEqual([1653, 2480])
  expect(rotationMatrix(4800, 3200, 90)).toEqual([0, 1, -1, 0, 3200, 0])
})

test('image paper follows the rotated proportions and fills the page', () => {
  const plan = pdfPageLayout(400, 200, 'image', 270)
  expect(plan.paperHeight).toBeCloseTo(297 * mm)
  expect(plan.paperWidth).toBeCloseTo(148.5 * mm)
  expect([plan.drawX, plan.drawY]).toEqual([0, 0])
  expect([plan.drawWidth, plan.drawHeight]).toEqual([plan.paperWidth, plan.paperHeight])
  expect(rotationMatrix(400, 200, 270)).toEqual([0, -1, 1, 0, 0, 400])
})

test('PDF embeds one independent JPEG per page, in sequence, with exact byte offsets', async () => {
  const images = [0, 90, 180].map(rotation => ({ width: 8, height: 12, rotation, path: 'secret-name.jpg' }))
  const order: number[] = []
  const output = await composePdf(images, 'image', async (item, plan, index) => {
    expect(item).toBe(images[index])
    expect(plan.pixelWidth).toBe(index === 1 ? 12 : 8)
    order.push(index)
    return jpeg
  })
  expect(order).toEqual([0, 1, 2])
  const text = Buffer.from(output).toString('latin1')
  expect(text.startsWith('%PDF-1.4')).toBe(true)
  expect(text).not.toContain('secret-name')
  expect(text.match(/\/DCTDecode/g)).toHaveLength(3)
  expect(text).toContain('/Count 3')
  expect(text).toContain('/Kids [3 0 R 6 0 R 9 0 R]')
  const offset = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1])
  const lines = text.slice(offset).split('\n')
  expect(lines[0]).toBe('xref')
  expect(lines[1]).toBe('0 12')
  for (let i = 1; i < 12; i++) {
    expect(text.slice(Number(lines[i + 2].slice(0, 10)))).toMatch(new RegExp(`^${i} 0 obj\\n`))
  }
})

test('limits both the number of images and the final file size including PDF overhead', async () => {
  const item = { width: 100, height: 80, rotation: 0 }
  const encode = vi.fn(async () => jpeg)
  await expect(composePdf(Array(21).fill(item), 'portrait', encode)).rejects.toThrow('20 张')
  expect(encode).not.toHaveBeenCalled()
  const large = new Uint8Array(39_999_999)
  large.set(jpeg)
  await expect(composePdf([item], 'portrait', async () => large)).rejects.toThrow('40 MB')
})
