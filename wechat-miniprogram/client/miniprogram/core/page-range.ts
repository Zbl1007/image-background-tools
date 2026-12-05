const PAGE_PART = /^\s*([0-9]+)\s*(?:-\s*([0-9]+)\s*)?$/
const INVALID_FORMAT = '页码格式不正确，请使用 1-3, 5 这样的写法。'

export function parsePages(text: string, pageCount: number, max = 100): number[] {
  const input = text.trim()
  if (!input) throw new Error('请填写页码，例如 1-3, 5。')
  if (input.length > 2000) throw new Error(INVALID_FORMAT)

  const pages = new Set<number>()
  const limitMessage = `每次最多转换 ${max} 页，请用「指定页码」分批转换。`
  for (const part of input.split(/[,，]/)) {
    const match = PAGE_PART.exec(part)
    if (!match) throw new Error(INVALID_FORMAT)

    const start = Number(match[1])
    const end = Number(match[2] ?? match[1])
    if (start < 1 || end < start || end > pageCount || !Number.isSafeInteger(end)) {
      throw new Error(`页码须在 1–${pageCount} 之间，范围须从小到大。`)
    }
    if (end - start + 1 > max) throw new Error(limitMessage)

    for (let page = start; page <= end; page++) pages.add(page)
    if (pages.size > max) throw new Error(limitMessage)
  }
  return [...pages].sort((a, b) => a - b)
}
