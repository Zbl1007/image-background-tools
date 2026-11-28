import { parsePages } from '../miniprogram/core/page-range'

test('accepts both comma forms and sorts unique pages', () => {
  expect(parsePages('5，1-2,2', 6)).toEqual([1, 2, 5])
  expect(parsePages(' 103， 101 - 103, 101 ', 103, 3)).toEqual([101, 102, 103])
})

test.each(['', ' \n '])('asks for a page range when the input is blank', (text) => {
  expect(() => parsePages(text, 6)).toThrow(new Error('请填写页码，例如 1-3, 5。'))
})

test.each(['a', '1--2', '1,', '１'])('rejects malformed range %j', (text) => {
  expect(() => parsePages(text, 6)).toThrow(new Error('页码格式不正确，请使用 1-3, 5 这样的写法。'))
})

test('rejects input beyond the server length limit', () => {
  expect(() => parsePages('0'.repeat(2000) + '1', 6))
    .toThrow(new Error('页码格式不正确，请使用 1-3, 5 这样的写法。'))
})

test.each(['0', '3-1', '7'])('rejects pages outside the document or in reverse order (%j)', (text) => {
  expect(() => parsePages(text, 6)).toThrow(new Error('页码须在 1–6 之间，范围须从小到大。'))
})

test('limits both individual ranges and the union of selected pages', () => {
  const defaultError = new Error('每次最多转换 100 页，请用「指定页码」分批转换。')
  expect(() => parsePages('1-101', 101)).toThrow(defaultError)
  expect(() => parsePages('1-100,101', 101)).toThrow(defaultError)
  expect(() => parsePages('1-4', 6, 3)).toThrow(new Error('每次最多转换 3 页，请用「指定页码」分批转换。'))
})
