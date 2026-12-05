export function progressText(s: {
  kind: 'cutout' | 'pdf'
  status: string
  position?: number
  done?: number
  total?: number
  message?: string
}): string {
  switch (s.status) {
    case 'queued': {
      const position = Math.max(1, s.position ?? 1)
      return `排队中，前面还有 ${position - 1} 张，约 ${position * 18} 秒`
    }
    case 'running':
      return s.kind === 'cutout'
        ? '正在识别人像和发丝…'
        : `正在转换第 ${s.done ?? 0}/${s.total ?? 0} 页…`
    case 'failed':
      return s.message ?? ''
    case 'expired':
      return '结果已过期，请重新处理。'
    default:
      return ''
  }
}
