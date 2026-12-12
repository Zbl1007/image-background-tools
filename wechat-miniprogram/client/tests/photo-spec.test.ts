import { PHOTO_SPECS, parseRequirements, validateKB, checkBytes, encodeSpec, decodeSpec, describeSpec } from '../miniprogram/core/photo-spec'
import { planPrint } from '../miniprogram/core/print-layout'
import { getQuota } from '../miniprogram/services/quota'
import { request } from '../miniprogram/services/http'

vi.mock('../miniprogram/services/http', () => ({ request: vi.fn() }))

test('extracts the entire application notice without reading the clipboard', () => {
  expect(parseRequirements('近期白底证件照，295×413 像素，JPG，大小 10–20 KB')).toEqual({
    values: { width: 295, height: 413, color: '#FFFFFF', format: 'jpg', minKB: 10, limitKB: 20 }, warnings: [],
  })
  expect(parseRequirements('宽４８０，高６４０，JPEG，≤50KB').values).toEqual({ width: 480, height: 640, format: 'jpg', limitKB: 50 })
  expect(parseRequirements('背景色 #438edb，宽度为 295px，高度 413px。不小于10KB，不能超过20KB').values)
    .toEqual({ color: '#438EDB', width: 295, height: 413, minKB: 10, limitKB: 20 })
  expect(parseRequirements('蓝色背景，295 * 413 px，10 KB 至 20 KB，png').values)
    .toEqual({ color: '#438EDB', width: 295, height: 413, minKB: 10, limitKB: 20, format: 'png' })
})

test('ambiguous choices and unsupported units are not auto-applied', () => {
  for (const notice of ['25×35 mm，蓝底或白底，JPG或PNG', '295x413 或 413x579', '无尺寸信息', '2.5×3.5cm', '10.5KB 以下', '0×100', '10MB', '10KB或20KB']) {
    const { values, warnings } = parseRequirements(notice)
    expect(values, notice).toEqual({})
    expect(warnings.length).toBeGreaterThan(0)
  }
  expect(parseRequirements('白底，295x413 或 413x579，20KB以内').values).toEqual({ color: '#FFFFFF', limitKB: 20 })
  expect(parseRequirements('红底 PNG 最小 30 KB，最大 20 KB').warnings.length).toBeGreaterThan(0)
  expect(parseRequirements('不低于10KB').values).toEqual({ minKB: 10 })
  expect(parseRequirements('高 413 像素，宽 295 像素').values).toEqual({ width: 295, height: 413 })
})

test('contradictory KB ranges block the notice while ambiguous choices keep confirmed fields', () => {
  const invalid = parseRequirements('红底 PNG 295×413 最小 30 KB，最大 20 KB')
  expect(invalid.values).toEqual({ color: '#D94646', format: 'png', width: 295, height: 413 })
  expect(invalid.warnings).toContain('文件大小下限不能超过上限。')
  expect(invalid.blocked).toBe(true)
  expect(parseRequirements('白底 30-20KB').blocked).toBe(true)
  const partial = parseRequirements('蓝底或红底 295×413 JPG 10-20KB')
  expect(partial.blocked).toBeFalsy()
  expect(partial.warnings).toContain('检测到多个底色，请手动选择。')
  expect(partial.values).toEqual({ width: 295, height: 413, format: 'jpg', minKB: 10, limitKB: 20 })
})

test('damaged codes never fall through to the format parser', () => {
  const valid = '1.295.413.jpg.0.20.cover.438EDB'
  for (const code of ['1.bad.413.jpg.0.20.cover.438EDB', '1.295.bad.jpg.0.20.cover.438EDB',
    '1..413.jpg.0.20.cover.438EDB', 'x.295.413.jpg.0.20.cover.438EDB', '1.295.413.jpg.0.20',
    '1.295.413.jpg.30.20.cover.438EDB', '1.295.jpg.0.20.cover.438EDB', `${valid}.extra`]) {
    const parsed = parseRequirements(code)
    expect(parsed.values, code).toEqual({})
    expect(parsed.blocked, code).toBe(true)
    expect(parsed.warnings.join(''), code).toContain('规格码无效')
  }
  expect(parseRequirements(`  ${valid}  `).values).toEqual(decodeSpec(valid))
  expect(parseRequirements('报名照.jpg，295×413，大小10-20KB').values).toEqual({
    width: 295, height: 413, format: 'jpg', minKB: 10, limitKB: 20,
  })
  expect(parseRequirements('2026.12.12. 报名照要求：295×413 JPG').values).toEqual({ width: 295, height: 413, format: 'jpg' })
})

test('strict inequalities prompt for manual entry and inclusive bounds keep their direction', () => {
  for (const text of ['文件大小>10KB', '大于10KB', '小于10KB', '＜ 10 KB', '超过10KB', '低于10KB']) {
    const parsed = parseRequirements(`白底 JPG，${text}`)
    expect(parsed.values, text).toEqual({ color: '#FFFFFF', format: 'jpg' })
    expect(parsed.warnings.join(''), text).toContain('手动')
  }
  for (const text of ['不能小于10KB', '不得小于10KB', '不小于10KB', '大于等于10KB', '>=10KB']) {
    expect(parseRequirements(text).values, text).toEqual({ minKB: 10 })
  }
  for (const text of ['不能大于10KB', '不得超过10KB', '不超过10KB', '小于等于10KB', '<=10KB']) {
    expect(parseRequirements(text).values, text).toEqual({ limitKB: 10 })
  }
})

test('checks inclusive boundaries in actual decimal bytes', () => {
  expect([9999,10000,20000,20001].map((size) => !checkBytes(size, 10, 20))).toEqual([false,true,true,false])
  expect(validateKB(null, null)).toBeNull()
  expect(validateKB(20, 20)).toBeNull()
  for (const value of [0, 0.1, 100001, NaN, Infinity]) {
    expect(validateKB(value, null)).toBeTruthy()
    expect(validateKB(null, value)).toBeTruthy()
  }
  expect(validateKB(30,20)).toBeTruthy()
})

test('strict versioned spec codes round trip without photo, job, text or crop data', () => {
  expect(PHOTO_SPECS.length).toBeGreaterThanOrEqual(7)
  for (const {id, label, ...spec} of PHOTO_SPECS) {
    expect(id).toBe(`${spec.width}x${spec.height}`)
    expect(label).toContain(String(spec.width))
    expect(decodeSpec(encodeSpec(spec))).toEqual(spec)
  }
  const spec = {width:295, height:413, format:'jpg', color:'#438EDB', minKB:10, limitKB:20, fit:'cover'} as const
  const privateData = { ...spec, jobId:'private', path:'/private', cropX:0.04, notice:'private' }
  const code = encodeSpec(privateData)
  expect(code).toMatch(/^[a-zA-Z0-9_.-]+$/)
  expect(code).toBe(encodeSpec(spec))
  expect(decodeSpec(code)).toEqual(spec)
  expect(describeSpec(spec)).toContain('295')
  expect(describeSpec(spec)).toContain('20')
  for (const bad of [null, 100, '', 'x'.repeat(200), '9'+code.slice(1), code+'-0',code.replace('295','99999'),code.replace('438EDB','xyz')]) {
    expect(decodeSpec(bad)).toBeNull()
  }
  for (const patch of [{width:0}, {height:1.5}, {width:4001,height:4000}, {color:'#123'}, {minKB:21}]) {
    expect(() => encodeSpec({...spec,...patch})).toThrow()
  }
})

test('six-inch sheets center unscaled copies, leaving trim marks in the gaps', () => {
  for (const [width, height, count] of [[295,413,10],[413,579,8],[480,640,3]]) {
    const paper = planPrint(width,height)
    expect(paper).toMatchObject({width:1800,height:1200})
    expect(paper.tiles).toHaveLength(count)
    expect(paper.lines.length).toBeGreaterThan(0)
    for (const tile of paper.tiles) {
      expect(tile).toMatchObject({width,height})
      expect(tile.x).toBeGreaterThan(0)
      expect(tile.y).toBeGreaterThan(0)
      expect(tile.x + width).toBeLessThan(1800)
      expect(tile.y + height).toBeLessThan(1200)
      for (const [x,y,endX,endY] of paper.lines) {
        expect(Math.max(x,endX) <= tile.x || Math.min(x,endX) >= tile.x+width || Math.max(y,endY) <= tile.y || Math.min(y,endY) >= tile.y+height).toBe(true)
      }
    }
  }
  for (const value of [0,1,Infinity,5000]) expect(() => planPrint(value,413)).toThrow()
})

test('quota reads authenticated counters from the existing endpoint', async () => {
  const counts = {cutout:{used:1,limit:20},pdfJobs:{used:1,limit:10},pdfPages:{used:5,limit:200},resetAt:'2026-12-13T00:00:00+08:00'}
  vi.mocked(request).mockResolvedValueOnce(counts)
  await expect(getQuota()).resolves.toEqual(counts)
  expect(request).toHaveBeenCalledWith({method:'GET', path:'/v1/me/quota'})
})
