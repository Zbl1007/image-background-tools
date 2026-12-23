import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

const root = fileURLToPath(new URL('../miniprogram/', import.meta.url))
const read = (path: string) => readFileSync(join(root, path), 'utf8')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

type Observers = Record<string, (this: Instance, value: never) => void>
interface Instance { data: Record<string, unknown>; setData(patch: Record<string, unknown>): void }

async function loadComponent(name: string) {
  const register = vi.fn()
  vi.stubGlobal('Component', register)
  await import(`../miniprogram/components/${name}/index.ts`)
  const definition = register.mock.calls[0][0] as { data: object; observers: Observers; methods: Record<string, () => void> }
  const setData = vi.fn(function (this: Instance, patch: Record<string, unknown>) { Object.assign(this.data, patch) })
  const instance = { data: structuredClone(definition.data), setData, ...definition.methods } as unknown as Instance & { shutterOpened(): void }
  return { definition, instance, setData }
}

test('a new backdrop paper unrolls over the previous one, and an unchanged color does nothing', async () => {
  const { definition: { observers }, instance, setData } = await loadComponent('stage')
  const show = (color: string) => observers.paper.call(instance, color as never)

  show('#FFFFFF')
  expect(instance.data.papers).toEqual([{ id: 1, tint: '#FCFBFA' }])
  show('#FFFFFF')
  expect(setData).toHaveBeenCalledTimes(1)
  show('#438EDB')
  expect(instance.data.papers).toEqual([{ id: 1, tint: '#FCFBFA' }, { id: 2, tint: '#C3D9EF' }])
  show('#D94646')
  expect(instance.data.papers).toMatchObject([{ id: 2 }, { id: 3 }])
  show('')
  expect(instance.data.papers).toEqual([])
})

test('the shutter plays once per request and clears itself', async () => {
  const { definition: { observers }, instance } = await loadComponent('stage')
  observers.shutter.call(instance, 0 as never)
  expect(instance.data.shutters).toEqual([])
  observers.shutter.call(instance, 1 as never)
  expect(instance.data.shutters).toEqual([1])
  instance.shutterOpened()
  expect(instance.data.shutters).toEqual([])
})

test('every scene used by a page is drawn, and its files work in the image component', async () => {
  const { SCENES } = await import('../miniprogram/components/scene/layers')
  const pages = readdirSync(join(root, 'pages')).map((page) => read(`pages/${page}/index.wxml`)).join('\n')
  const used = [...pages.matchAll(/<scene\b[^>]*\bname="([^"]*)"/g)]
    .flatMap(([, name]) => name.startsWith('{{') ? [...name.matchAll(/[?:] '([\w-]+)'/g)].map(([, value]) => value) : [name])
  expect(used.length).toBeGreaterThan(3)
  for (const name of used) expect(Object.keys(SCENES)).toContain(name)

  for (const src of Object.values(SCENES).flat().map((layer) => layer.src)) {
    expect(existsSync(join(root, src)), src).toBe(true)
    // 微信 image 组件的 SVG 不支持 <style> 和百分比单位。
    expect(read(src), src).not.toMatch(/<style|style=|\d%/)
  }
})

test('the bundled title font covers every title', () => {
  const covered = new Set(/字符：(.*?) \*\//s.exec(read('styles/title-font.wxss'))?.[1])
  expect(covered.size).toBeGreaterThan(20)
  const folders = ['pages', 'components'].flatMap((kind) => readdirSync(join(root, kind)).map((name) => `${kind}/${name}`))
  const titles = folders.flatMap((folder) => {
    const file = `${folder}/index.wxml`
    return existsSync(join(root, file)) ? [...read(file).matchAll(/<(text|view) class="title[ "][^>]*>([^<]*)</g)].map((match) => match[2]) : []
  })
  expect(titles.length).toBeGreaterThan(6)
  for (const title of titles) {
    const shown = title.startsWith('{{') ? [...title.matchAll(/'([^']*)'/g)].map((match) => match[1]).join('') : title
    for (const character of shown.replace(/\s/g, '')) expect(covered.has(character), `${title}: ${character}`).toBe(true)
  }
})

test('the old blue theme is gone from markup, styles and configuration', () => {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.(wxml|wxss|json|ts)$/.test(file))
  for (const file of files) {
    expect(read(file).match(/#(?:245FB0|EDF4FF|E9EBEE|5E6772|DCE0E5|CFD5DE)/i)?.[0], file).toBeUndefined()
  }
})
