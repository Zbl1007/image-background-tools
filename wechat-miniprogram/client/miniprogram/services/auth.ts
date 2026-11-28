import { ApiError, sendRequest } from './http-transport'

const TOKEN_KEY = 'dise.token'
const LOGIN_MESSAGE = '微信登录失败，请重新打开小程序后重试。'
let loginInFlight: Promise<string> | undefined

async function login(): Promise<string> {
  const code = await new Promise<string>((resolve, reject) => {
    wx.login({
      success: ({ code }) => resolve(code),
      fail: () => reject(new ApiError('AUTH_REQUIRED', 0, LOGIN_MESSAGE)),
    })
  })
  if (!code) throw new ApiError('AUTH_REQUIRED', 0, LOGIN_MESSAGE)

  const result = await sendRequest<{ token: string }>({ method: 'POST', path: '/v1/auth/login', data: { code } })
  if (typeof result?.token !== 'string' || !result.token) throw new ApiError('INTERNAL', 200, LOGIN_MESSAGE)
  wx.setStorageSync(TOKEN_KEY, result.token)
  return result.token
}

export function ensureToken(): Promise<string> {
  if (loginInFlight) return loginInFlight
  const token: unknown = wx.getStorageSync(TOKEN_KEY)
  return typeof token === 'string' && token ? Promise.resolve(token) : relogin()
}

export function relogin(): Promise<string> {
  loginInFlight ??= login().finally(() => { loginInFlight = undefined })
  return loginInFlight
}
