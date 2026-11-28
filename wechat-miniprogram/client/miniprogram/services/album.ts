type SaveResult = 'saved' | 'denied' | 'cancelled'

export async function saveToAlbum(path: string): Promise<SaveResult> {
  const result = await trySaveToAlbum(path)
  if (result !== 'denied') return result
  return await requestAlbumPermission() ? trySaveToAlbum(path) : 'denied'
}

function trySaveToAlbum(path: string): Promise<SaveResult> {
  return new Promise((resolve, reject) => {
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => resolve('saved'),
      fail: ({ errMsg, errno }: WechatMiniprogram.GeneralCallbackResult & { errno?: number }) => {
        if (errno === 1 || errno === 104 || /\bcancel(?:led|ed)?\b/i.test(errMsg)) {
          resolve('cancelled')
        } else if (errno === 103 || /\b(?:auth(?:orize)? (?:deny|denied)|system permission denied)\b/i.test(errMsg)) {
          resolve('denied')
        } else {
          reject(new Error('无法保存图片，请检查相册后重试。'))
        }
      },
    })
  })
}

function requestAlbumPermission(): Promise<boolean> {
  return new Promise((resolve) => {
    wx.showModal({
      content: '需要相册权限才能保存图片。',
      confirmText: '去设置',
      success: ({ confirm }) => {
        if (!confirm) {
          resolve(false)
          return
        }
        wx.openSetting({
          success: ({ authSetting }) => resolve(authSetting['scope.writePhotosAlbum'] === true),
          fail: () => resolve(false),
        })
      },
      fail: () => resolve(false),
    })
  })
}
