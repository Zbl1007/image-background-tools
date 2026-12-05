import { vi } from 'vitest'

type Call<Option, Response> = Omit<Option, 'success' | 'fail'> & {
  success: (response: Response) => void
  fail: (error: { errMsg: string }) => void
}

type HttpResponse = { statusCode: number; data?: unknown }

export function installWxMock(token = 'cached-token') {
  const storage = new Map<string, unknown>([['dise.token', token]])
  const mock = {
    getAccountInfoSync: vi.fn(() => ({ miniProgram: { envVersion: 'develop' } })),
    request: vi.fn<(o: Call<WechatMiniprogram.RequestOption, HttpResponse>) => void>(),
    uploadFile: vi.fn<(o: Call<WechatMiniprogram.UploadFileOption, { statusCode: number; data: string }>) => void>(),
    downloadFile: vi.fn<(o: Call<WechatMiniprogram.DownloadFileOption, { statusCode: number; tempFilePath?: string }>) => void>(),
    login: vi.fn((o: Call<WechatMiniprogram.LoginOption, { code: string }>) => o.success({ code: 'wx-code' })),
    getStorageSync: vi.fn((key: string) => storage.get(key)),
    setStorageSync: vi.fn((key: string, value: unknown) => { storage.set(key, value) }),
    showModal: vi.fn<(o: Call<WechatMiniprogram.ShowModalOption, { confirm: boolean; cancel: boolean }>) => void>(),
  }
  vi.stubGlobal('wx', mock)
  return mock
}
