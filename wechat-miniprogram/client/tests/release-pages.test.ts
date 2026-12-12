import { readFileSync } from 'node:fs'
import { URL } from 'node:url'

const tools = [
  { name: 'cutout', load: () => import('../miniprogram/pages/cutout/index') },
  { name: 'stitch', load: () => import('../miniprogram/pages/stitch/index') },
  { name: 'collage', load: () => import('../miniprogram/pages/collage/index') },
  { name: 'pdf', load: () => import('../miniprogram/pages/pdf/index') },
]

function readSource(path: string): string {
  return readFileSync(new URL(`../miniprogram/${path}`, import.meta.url), 'utf8')
}

afterEach(() => vi.unstubAllGlobals())

test.each(tools)('$name shares the tool page with the common title', async ({ name, load }) => {
  const registerPage = vi.fn<(page: { onShareAppMessage?: () => object }) => void>()
  vi.stubGlobal('Page', registerPage)
  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  })
  await load()

  expect(registerPage).toHaveBeenCalledTimes(1)
  expect(registerPage.mock.calls[0][0].onShareAppMessage?.()).toEqual({
    title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片',
    path: `/pages/${name}/index`,
    ...(name === 'cutout' ? { imageUrl: '/assets/portrait.jpg' } : {}),
  })
})

test.each(tools)('$name links to the privacy explanation', ({ name }) => {
  const link = /<navigator\b[^>]*\burl="\/pages\/privacy\/index"[^>]*>\s*文件怎么处理\s*<\/navigator>/
  expect(link.test(readSource(`pages/${name}/index.wxml`)), '缺少「文件怎么处理」入口').toBe(true)
})

test('registers a privacy page that explains how each kind of data is handled', () => {
  const app = JSON.parse(readSource('app.json'))
  expect(app.pages).toContain('pages/privacy/index')
  const explanation = readSource('pages/privacy/index.wxml')
  for (const section of ['抠图上传的照片', '抠图蒙版', 'PDF 原文件', 'PDF 输出图片', 'PDF 密码', '使用额度', '访问日志']) {
    expect(explanation).toContain(section)
  }
  for (const section of ['图片压缩', '分享规格', 'KB 上下限', '图片转 PDF', '看图选页']) {
    expect(explanation).toContain(section)
  }
})

test('opens resize from the photo tab with local drawing, output checks and a working retry action', () => {
  const app = JSON.parse(readSource('app.json'))
  expect(app.pages).toContain('pages/resize/index')
  expect(readSource('pages/cutout/index.wxml')).toContain('url="/pages/resize/index"')
  const config = JSON.parse(readSource('pages/resize/index.json'))
  expect(config.usingComponents['work-canvas']).toBe('/components/work-canvas/index')
  const markup = readSource('pages/resize/index.wxml')
  for (const binding of ['<stage', '/assets/coast.jpg', '<work-canvas', 'bind:canvasready="onCanvasReady"',
    '<check-sheet', 'ok="{{result.ok}}"', 'bind:retryjpg="retryJpg"', 'bind:save="save"',
    '<privacy-popup', 'url="/pages/privacy/index"']) {
    expect(markup).toContain(binding)
  }
  const button = markup.match(/<button\b[^>]*bindtap="generate"[^>]*>/)?.[0]
  expect(button).toContain('validationError')
  expect(button).not.toMatch(/\berror\b/)
})
