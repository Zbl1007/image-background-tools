import { requestPrivacyAuthorization, type PrivacyResolve } from './services/privacy'

App({
  onLaunch() {
    // 基础库 2.32.3 起传入 resolve 函数，5.3.1 的声明仍写作 GeneralCallbackResult。
    wx.onNeedPrivacyAuthorization((resolve) => {
      requestPrivacyAuthorization(resolve as unknown as PrivacyResolve)
    })
  },
})
