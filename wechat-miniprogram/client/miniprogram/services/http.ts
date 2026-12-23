import { ensureToken, relogin } from './auth'
import { API_BASE } from './env'
import { ApiError, isSuccess, parseJson, responseError, sendRequest } from './http-transport'
import type { AuthorizationHeader, JsonRequest } from './http-transport'
import { releaseTempFile } from './temp-files'

export { ApiError } from './http-transport'

async function withAuth<T>(send: (header: AuthorizationHeader) => Promise<T>): Promise<T> {
  const token = await ensureToken()
  try {
    return await send({ Authorization: `Bearer ${token}` })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error
  }

  // A late 401 can arrive after another request has already refreshed this token.
  const current = await ensureToken()
  const refreshed = current === token ? await relogin() : current
  return send({ Authorization: `Bearer ${refreshed}` })
}

export function request<T>({ auth = true, ...options }: JsonRequest & { auth?: boolean }): Promise<T> {
  return auth ? withAuth((header) => sendRequest<T>(options, header)) : sendRequest<T>(options)
}

export function upload<T>(path: string, filePath: string, field: 'image' | 'file'): Promise<T> {
  return withAuth((header) => new Promise<T>((resolve, reject) => {
    wx.uploadFile({
      url: `${API_BASE}${path}`,
      filePath,
      name: field,
      header,
      success: ({ statusCode, data }) => {
        if (!isSuccess(statusCode)) {
          reject(responseError(statusCode, data))
          return
        }
        const body = parseJson(data)
        if (body === undefined) reject(responseError(statusCode))
        else resolve(body as T)
      },
      fail: () => reject(new ApiError('NETWORK', 0)),
    })
  }))
}

export function download(path: string): Promise<string> {
  return withAuth(async (header) => {
    const { statusCode, tempFilePath } = await new Promise<WechatMiniprogram.DownloadFileSuccessCallbackResult>((resolve, reject) => {
      wx.downloadFile({
        url: `${API_BASE}${path}`,
        header,
        success: resolve,
        fail: () => reject(new ApiError('NETWORK', 0)),
      })
    })
    if (isSuccess(statusCode) && tempFilePath) return tempFilePath

    // wx.downloadFile writes HTTP error bodies to the temporary file as well.
    const body = tempFilePath ? await readDownloadError(tempFilePath) : undefined
    throw responseError(statusCode, body)
  })
}

function readDownloadError(path: string): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'utf8',
      success: ({ data }) => resolve(data),
      fail: reject,
    })
  }).catch(() => undefined).finally(() => releaseTempFile(path))
}
