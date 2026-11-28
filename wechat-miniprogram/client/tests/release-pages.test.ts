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
})
