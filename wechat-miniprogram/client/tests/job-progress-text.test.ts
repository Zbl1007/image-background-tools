import { progressText } from '../miniprogram/core/job-text'

test('queued jobs show how many are ahead and the estimated wait', () => {
  expect(progressText({ kind: 'cutout', status: 'queued', position: 1 }))
    .toBe('排队中，前面还有 0 张，约 18 秒')
  expect(progressText({ kind: 'cutout', status: 'queued', position: 3 }))
    .toBe('排队中，前面还有 2 张，约 54 秒')
})

test('running cutout jobs describe what is being processed', () => {
  expect(progressText({ kind: 'cutout', status: 'running' })).toBe('正在识别人像和发丝…')
})

test('running PDF jobs show the page count', () => {
  expect(progressText({ kind: 'pdf', status: 'running', done: 2, total: 5 }))
    .toBe('正在转换第 2/5 页…')
})

test('PDF queues count jobs, without the portrait model time estimate', () => {
  expect(progressText({ kind: 'pdf', status: 'queued', position: 4 })).toBe('排队中，前面还有 3 个任务')
  expect(progressText({ kind: 'pdf', status: 'running', done: 0, total: 3 })).toBe('正在准备转换 3 页…')
})

test('failed jobs display the server message as given', () => {
  const message = '现在排队的人较多，请过几分钟再试。'
  expect(progressText({ kind: 'cutout', status: 'failed', message })).toBe(message)
})

test('expired jobs ask the user to start again', () => {
  expect(progressText({ kind: 'cutout', status: 'expired' })).toBe('结果已过期，请重新处理。')
})
