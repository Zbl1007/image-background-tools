import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/lint-mp.mjs', import.meta.url))
const page = 'pages/example/index'
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dise-lint-mp-'))
  mkdirSync(join(root, 'pages/example'), { recursive: true })
  writeFileSync(join(root, 'app.json'), JSON.stringify({ pages: [page] }))
  writeFileSync(join(root, `${page}.ts`), 'Page({})')
  writeFileSync(join(root, `${page}.json`), '{}')
  writeFileSync(join(root, `${page}.wxss`), 'view { color: red; }')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function lint(wxml?: string) {
  if (wxml !== undefined) writeFileSync(join(root, `${page}.wxml`), wxml)
  const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
  if (result.error) throw result.error
  return result
}

test('reports the missing WXML of a declared page', () => {
  const result = lint()
  expect(result.status).toBe(1)
  expect(result.stderr).toMatch(/app\.json:\d+:.*pages\/example\/index\.wxml/)
})

test('reports a mismatched WXML closing tag at its line', () => {
  const result = lint('<view>\n  <text>内容</view>\n')
  expect(result.status).toBe(1)
  expect(result.stderr).toMatch(/pages\/example\/index\.wxml:2:.*<text>.*<\/view>/)
})

test('reports an unclosed WXML attribute quote at its line', () => {
  const result = lint('<view>\n  <text class="unfinished>内容</text>\n</view>\n')
  expect(result.status).toBe(1)
  expect(result.stderr).toMatch(/pages\/example\/index\.wxml:2:.*属性.*引号/)
})

test('rejects a closing tag without a name', () => {
  const result = lint('<view />\n</>')
  expect(result.status).toBe(1)
  expect(result.stderr).toMatch(/pages\/example\/index\.wxml:2:.*结束标签/)
})

test('accepts WXML fragments with self-closing tags, directives and expressions', () => {
  const result = lint([
    '<wxs src="./helpers.wxs" module="helpers" />',
    '<wxs module="inline">module.exports = { fewer: function (a, b) { return a<b; } };</wxs>',
    '<view wx:if="{{count < 2}}"><image /><input disabled /></view>',
    '<view wx:else />',
  ].join('\n'))
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
})
