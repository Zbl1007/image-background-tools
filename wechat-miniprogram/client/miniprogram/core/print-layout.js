// 6 × 4 inches at 300 pixels per inch. Keep a 1 mm unprinted border and
// space for short crop marks so a white background also has a visible edge.
export function planPrint(width, height) {
  const paper = { width: 1800, height: 1200, tiles: [], lines: [] }
  const margin = 12
  const gap = 16
  if (![width, height].every(value => Number.isInteger(value) && value >= 60)) {
    throw new Error('冲印单张宽高至少为 60 像素，请选择合适的证件照尺寸。')
  }
  const columns = Math.floor((paper.width - 2 * margin + gap) / (width + gap))
  const rows = Math.floor((paper.height - 2 * margin + gap) / (height + gap))
  if (!columns || !rows) throw new Error('六寸相纸放不下此规格，请选择较小尺寸。')
  const left = Math.floor((paper.width - columns * (width + gap) + gap) / 2)
  const top = Math.floor((paper.height - rows * (height + gap) + gap) / 2)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = left + col * (width + gap)
      const y = top + row * (height + gap)
      paper.tiles.push({ x, y, width, height })
      for (const dx of [-1, 1]) {
        for (const dy of [-1, 1]) {
          const edgeX = dx < 0 ? x : x + width
          const edgeY = dy < 0 ? y : y + height
          paper.lines.push([edgeX + 2 * dx, edgeY, edgeX + 7 * dx, edgeY],
            [edgeX, edgeY + 2 * dy, edgeX, edgeY + 7 * dy])
        }
      }
    }
  }
  return paper
}
