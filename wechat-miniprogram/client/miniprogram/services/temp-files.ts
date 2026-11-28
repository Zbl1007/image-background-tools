export function releaseTempFile(path: string): void {
  // A temporary path may already have been reclaimed by WeChat.
  wx.getFileSystemManager().unlink({ filePath: path, fail: () => {} })
}
