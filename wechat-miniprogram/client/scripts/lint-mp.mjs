import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QuoteType, Tokenizer } from 'htmlparser2'
import { findNodeAtLocation, parseTree, printParseErrorCode } from 'jsonc-parser'
import postcss from 'postcss'
import ts from 'typescript'

const root = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../miniprogram/', import.meta.url))
const appFile = join(root, 'app.json')
const entryExtensions = ['.ts', '.wxml', '.wxss', '.json']
let problems = 0

function report(file, line, reason) {
  console.error(relative(root, file) + ':' + line + ': ' + reason)
  problems += 1
}

function* walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) yield* walk(file)
    else if (entry.isFile()) yield file
  }
}

function lineAt(source, offset) {
  return source.slice(0, offset).split(/\r\n|\r|\n/).length
}

function referencePath(node, base, label, error, fallbackOffset = 0) {
  if (node?.type !== 'string' || !node.value.trim()) {
    error(node?.offset ?? fallbackOffset, label + ' 必须是非空路径')
    return undefined
  }
  return node.value.startsWith('/')
    ? resolve(root, node.value.replace(/^\/+/, ''))
    : resolve(base, node.value)
}

function checkEntry(path, files, missing) {
  for (const extension of entryExtensions) {
    const file = path + extension
    if (!files.has(file)) missing(relative(root, file))
  }
}

function arrayItems(node, label, error, fallbackOffset = 0) {
  if (node?.type === 'array') return node.children ?? []
  error(node?.offset ?? fallbackOffset, label + ' 必须是数组')
  return []
}

function checkApp(tree, files, error) {
  const checkedPages = new Set()
  function checkPage(node, base, offset) {
    const page = referencePath(node, base, '页面', error, offset)
    if (!page || checkedPages.has(page)) return
    checkedPages.add(page)
    checkEntry(page, files, (file) => error(node.offset, '页面缺少文件 ' + file))
  }

  for (const node of arrayItems(findNodeAtLocation(tree, ['pages']), 'pages', error)) {
    checkPage(node, root)
  }

  for (const key of ['subpackages', 'subPackages']) {
    const groups = findNodeAtLocation(tree, [key])
    if (!groups) continue
    for (const group of arrayItems(groups, key, error)) {
      const base = referencePath(findNodeAtLocation(group, ['root']), root, '分包 root', error, group.offset)
      const pages = findNodeAtLocation(group, ['pages'])
      if (!base) continue
      for (const page of arrayItems(pages, '分包 pages', error, group.offset)) checkPage(page, base)
    }
  }

  const tabBar = findNodeAtLocation(tree, ['tabBar'])
  if (!tabBar) return
  const tabs = arrayItems(findNodeAtLocation(tabBar, ['list']), 'tabBar.list', error, tabBar.offset)
  for (const tab of tabs) {
    checkPage(findNodeAtLocation(tab, ['pagePath']), root, tab.offset)
    for (const key of ['iconPath', 'selectedIconPath']) {
      const icon = findNodeAtLocation(tab, [key])
      if (!icon) continue
      const file = referencePath(icon, root, key, error)
      if (file && !files.has(file)) error(icon.offset, 'tabBar 图标不存在 ' + relative(root, file))
    }
  }
}

function checkJson(file, source, files, error) {
  const errors = []
  const tree = parseTree(source, errors, { disallowComments: true, allowTrailingComma: false })
  for (const problem of errors) {
    error(problem.offset, 'JSON 语法错误 ' + printParseErrorCode(problem.error))
  }
  if (!tree || errors.length) return

  if (file === appFile) checkApp(tree, files, error)

  const components = findNodeAtLocation(tree, ['usingComponents'])
  if (!components) return
  if (components.type !== 'object') {
    error(components.offset, 'usingComponents 必须是对象')
    return
  }
  for (const { children: [name, node] } of components.children ?? []) {
    const component = referencePath(node, dirname(file), '组件 ' + name.value, error)
    if (component) {
      checkEntry(component, files, (missing) => error(node.offset, '组件 ' + name.value + ' 缺少文件 ' + missing))
    }
  }
}

function checkWxml(source, error) {
  const embedded = new RegExp([
    /<!--[\s\S]*?(?:-->|$)/.source,
    /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/.source,
    /(<wxs(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*(?<!\/)>)([\s\S]*?)(?=<\/wxs\s*>|$)/.source,
    /\{\{[\s\S]*?\}\}/.source,
  ].join('|'), 'g')
  // 屏蔽绑定表达式和内联 WXS 的内容，保留偏移和换行。
  const mask = (code) => code.replace(/[^\r\n]/g, 'x')
  const markup = source.replace(embedded, (match, wxsTag, script) => {
    if (wxsTag) return wxsTag + mask(script)
    return match.startsWith('{{') ? mask(match) : match
  })
  const stack = []
  const ignore = () => {}
  let opening
  let attribute
  let consumed = 0
  // Tokenizer 保留原始开闭标签。HTML Parser 会隐式修复不配对的标签。
  const tokenizer = new Tokenizer({ xmlMode: true, decodeEntities: false }, {
    onopentagname(start, end) {
      opening = { name: markup.slice(start, end), offset: start - 1 }
    },
    onopentagend(end) {
      stack.push(opening)
      opening = undefined
      consumed = end + 1
    },
    onselfclosingtag(end) {
      opening = undefined
      consumed = end + 1
    },
    onclosetag(start, end) {
      const closing = markup.slice(start, end)
      const tag = stack.pop()
      if (!tag) error(start, '未找到 </' + closing + '> 对应的开始标签')
      else if (tag.name !== closing) error(start, '标签不匹配，<' + tag.name + '> 遇到 </' + closing + '>')

      const terminator = /^\s*>/.exec(markup.slice(end))
      if (terminator) consumed = end + terminator[0].length
      else error(start, '结束标签 </' + closing + '> 格式错误')
    },
    onattribname(start, end) {
      attribute = { name: markup.slice(start, end), offset: start, end }
      if (/["'<]/.test(attribute.name)) error(start, '属性名称或引号格式错误')
    },
    onattribend(quote) {
      if (quote === QuoteType.Unquoted) error(attribute.offset, '属性 ' + attribute.name + ' 的值必须用引号括起')
      attribute = undefined
    },
    ontext(start, end) {
      const unnamedClosing = /<\/\s*>/.exec(markup.slice(start, end))
      if (unnamedClosing) error(start + unnamedClosing.index, '结束标签缺少名称')
      consumed = end
    },
    oncomment(start, end, terminator) {
      if (!terminator) error(start, '注释未闭合')
      consumed = end + 1
    },
    oncdata(start, end, terminator) {
      if (!terminator) error(start, 'CDATA 未闭合')
      consumed = end + 1
    },
    ondeclaration(_start, end) { consumed = end + 1 },
    onprocessinginstruction(_start, end) { consumed = end + 1 },
    onattribdata: ignore,
    onattribentity: ignore,
    ontextentity: ignore,
    onend: ignore,
  })
  tokenizer.write(markup)
  tokenizer.end()

  if (attribute && /^\s*=\s*['"]/.test(markup.slice(attribute.end))) {
    error(attribute.offset, '属性 ' + attribute.name + ' 的引号未闭合')
  } else if (opening || markup.slice(consumed).trimStart().startsWith('<')) {
    error(opening?.offset ?? consumed, '标签未闭合')
  }
  for (const tag of stack) error(tag.offset, '标签 <' + tag.name + '> 未闭合')
}

function checkCore(file, source, error) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  function visit(node) {
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && ts.isIdentifier(node.expression) && node.expression.text === 'wx') {
      error(node.getStart(ast), 'core/ 中禁止访问 wx API')
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

const files = new Set(statSync(root, { throwIfNoEntry: false })?.isDirectory() ? walk(root) : [])
if (!files.has(appFile)) report(appFile, 1, '文件不存在')
for (const file of files) {
  const isCoreSource = file.startsWith(join(root, 'core') + sep) && /\.[cm]?[jt]sx?$/.test(file)
  if (!isCoreSource && !/\.(json|wxml|wxss)$/.test(file)) continue

  const source = readFileSync(file, 'utf8')
  const error = (offset, reason) => report(file, lineAt(source, offset), reason)
  if (file.endsWith('.json')) checkJson(file, source, files, error)
  else if (file.endsWith('.wxml')) checkWxml(source, error)
  else if (file.endsWith('.wxss')) {
    try {
      postcss.parse(source, { from: file })
    } catch (syntaxError) {
      report(file, syntaxError.line ?? 1, syntaxError.reason ?? syntaxError.message)
    }
  } else checkCore(file, source, error)
}

if (problems) process.exitCode = 1
else console.log('小程序静态检查通过')
