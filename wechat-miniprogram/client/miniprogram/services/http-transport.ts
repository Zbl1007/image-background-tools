import { API_BASE } from './env'

const NETWORK_MESSAGE = '网络连接失败，请检查网络后重试。'
const SERVER_MESSAGE = '服务器出了点问题，请稍后再试。'
const statusErrors: Partial<Record<number, [string, string]>> = {
  401: ['AUTH_INVALID', '登录已过期，请重新打开小程序。'],
  404: ['JOB_NOT_FOUND', '任务不存在或已过期，请重新开始。'],
  410: ['JOB_EXPIRED', '结果已过期，请重新处理。'],
  413: ['FILE_TOO_LARGE', '文件太大，请换一个较小的文件。'],
  503: ['QUEUE_FULL', '现在排队的人较多，请过几分钟再试。'],
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message = code === 'NETWORK' ? NETWORK_MESSAGE : SERVER_MESSAGE,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface JsonRequest {
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  data?: object
}

export type AuthorizationHeader = { Authorization: string }

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300
}

export function parseJson(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

export function responseError(status: number, body?: unknown): ApiError {
  const payload = typeof body === 'string' ? parseJson(body) : body
  const error = (payload as { error?: unknown } | null | undefined)?.error
  if (error && typeof error === 'object') {
    const { code, message, ...extra } = error as Record<string, unknown>
    if (typeof code === 'string' && typeof message === 'string') {
      return new ApiError(code, status, message, extra)
    }
  }

  const [code, message] = statusErrors[status] ?? ['INTERNAL', SERVER_MESSAGE]
  return new ApiError(code, status, message)
}

export function sendRequest<T>({ method, path, data }: JsonRequest, header?: AuthorizationHeader): Promise<T> {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${API_BASE}${path}`,
      method,
      data,
      header,
      success: ({ statusCode, data }) => {
        if (isSuccess(statusCode)) resolve((statusCode === 204 ? undefined : data) as T)
        else reject(responseError(statusCode, data))
      },
      fail: () => reject(new ApiError('NETWORK', 0)),
    })
  })
}
