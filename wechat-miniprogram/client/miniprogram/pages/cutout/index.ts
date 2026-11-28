Page({
  data: { demoColor: '#FFFFFF' },
  changeDemoColor(event: WechatMiniprogram.CustomEvent<{ hex: string }>) {
    this.setData({ demoColor: event.detail.hex })
  },
})
