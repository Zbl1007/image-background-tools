import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { runInNewContext } from 'node:vm'
import {
  clampJunction, count, layout, placement, TEMPLATES, traceCell, type Cell,
} from '../miniprogram/core/collage-layout'

interface DesktopLayout {
  templates: typeof TEMPLATES
  count: typeof count
  layout: typeof layout
  placement: typeof placement
  traceCell: typeof traceCell
  clampJunction: typeof clampJunction
}

const desktopPath = new URL('../../../collage-layout.js', import.meta.url)
const sandbox: { window: { CollageLayout?: DesktopLayout } } = { window: {} }
runInNewContext(readFileSync(desktopPath, 'utf8'), sandbox, { filename: desktopPath.pathname })
const desktop = sandbox.window.CollageLayout!

test('31 templates with the same ids, groups, names and parameters', () => {
  expect(TEMPLATES).toHaveLength(31)
  expect(TEMPLATES).toEqual(desktop.templates)
})

test.each(desktop.templates)('layout parity for $id', (desktopTemplate) => {
  const { id } = desktopTemplate
  const template = TEMPLATES.find((candidate) => candidate.id === id)
  if (!template) throw new Error(`Missing template: ${id}`)

  for (let n = 1; n <= 9; n++) {
    expect(count(template, n)).toBe(desktop.count(desktopTemplate, n))
    for (const ratio of ['template', 1, 0.75] as const) {
      for (const caption of [false, true]) {
        const opts = { longEdge: 2160, ratio, margin: 4, gap: 1.5, caption, junction: { x: 0.62, y: 0.4 } }
        expect(layout(template, n, opts), `n=${n}, ratio=${ratio}, caption=${caption}`)
          .toEqual(desktop.layout(desktopTemplate, n, opts))
      }
    }
  }
})

test('placement parity for default and clamped offsets', () => {
  const photo = { w: 1200, h: 800, angle: 35, zoom: 1.4, offsetX: 0.3, offsetY: -0.2 }
  const cell = { x: 0, y: 0, w: 500, h: 700 }

  expect(placement(photo, cell)).toEqual(desktop.placement(photo, cell))
  expect(placement(photo, cell, 2, -3)).toEqual(desktop.placement(photo, cell, 2, -3))
})

const pathCases: { name: string; cell: Cell }[] = [
  { name: 'rectangle', cell: { x: 10, y: 20, w: 30, h: 40 } },
  { name: 'triangle', cell: { x: 0, y: 0, w: 30, h: 40, points: [[0, 0], [30, 0], [10, 40]] } },
]

test.each(pathCases)('traceCell parity for $name', ({ cell }) => {
  function commandsFor(draw: typeof traceCell): [string, ...number[]][] {
    const commands: [string, ...number[]][] = []
    draw({
      beginPath: () => commands.push(['beginPath']),
      rect: (x, y, w, h) => commands.push(['rect', x, y, w, h]),
      moveTo: (x, y) => commands.push(['moveTo', x, y]),
      lineTo: (x, y) => commands.push(['lineTo', x, y]),
      closePath: () => commands.push(['closePath']),
    }, cell)
    return commands
  }

  expect(commandsFor(traceCell)).toEqual(commandsFor(desktop.traceCell))
})

test('junction bounds match the desktop version', () => {
  const values = [0, 0.15, 0.5, 0.85, 1]
  expect(values.map(clampJunction)).toEqual(values.map(desktop.clampJunction))
})
