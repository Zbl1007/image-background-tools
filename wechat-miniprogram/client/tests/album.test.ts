import { installWxMock } from './wx-mock'

afterEach(() => vi.unstubAllGlobals())

test('album denial offers settings and saves the same file after permission is granted', async () => {
  const wxMock = installWxMock()
  const saveImageToPhotosAlbum = vi.fn<(o: WechatMiniprogram.SaveImageToPhotosAlbumOption) => void>()
    .mockImplementationOnce(({ fail }) => fail?.({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }))
    .mockImplementationOnce(({ success }) => success?.({ errMsg: 'saveImageToPhotosAlbum:ok' }))
  const openSetting = vi.fn(({ success }: WechatMiniprogram.OpenSettingOption) => success?.({
    authSetting: { 'scope.writePhotosAlbum': true }, subscriptionsSetting: { mainSwitch: false }, errMsg: 'openSetting:ok',
  }))
  wxMock.showModal.mockImplementation(({ success }) => success({ confirm: true, cancel: false }))
  Object.assign(wxMock, { saveImageToPhotosAlbum, openSetting })
  const { saveToAlbum } = await import('../miniprogram/services/album')

  await expect(saveToAlbum('result.png')).resolves.toBe('saved')
  expect(wxMock.showModal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    content: '需要相册权限才能保存图片。', confirmText: '去设置',
  }))
  expect(openSetting).toHaveBeenCalledTimes(1)
  expect(saveImageToPhotosAlbum.mock.calls.map(([o]) => o.filePath)).toEqual(['result.png', 'result.png'])
})

test('an unrelated save error does not open the permission prompt', async () => {
  const wxMock = installWxMock()
  const saveImageToPhotosAlbum = vi.fn(({ fail }: WechatMiniprogram.SaveImageToPhotosAlbumOption) => {
    fail?.({ errMsg: 'saveImageToPhotosAlbum:fail file not found' })
  })
  Object.assign(wxMock, { saveImageToPhotosAlbum })
  const { saveToAlbum } = await import('../miniprogram/services/album')

  await expect(saveToAlbum('missing.png')).rejects.toThrow('无法保存图片，请检查相册后重试。')
  expect(wxMock.showModal).not.toHaveBeenCalled()
})
