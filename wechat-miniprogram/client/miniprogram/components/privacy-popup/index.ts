import { attachPrivacyPopup, openPrivacyContract } from '../../services/privacy'

interface PopupInstance {
  popup?: ReturnType<typeof attachPrivacyPopup>
}

type PopupMethods = {
  register(): void
  unregister(): void
  viewContract(): void
  agree(event: WechatMiniprogram.BaseEvent): void
  disagree(): void
  stopScroll(): void
}

Component<{ visible: boolean }, {}, PopupMethods, [], PopupInstance>({
  options: { styleIsolation: 'apply-shared', virtualHost: true },
  data: { visible: false },
  lifetimes: {
    attached() { this.register() },
    detached() { this.unregister() },
  },
  pageLifetimes: {
    show() { this.register() },
    hide() { this.unregister() },
  },
  methods: {
    register() {
      if (!this.popup) this.popup = attachPrivacyPopup((visible) => this.setData({ visible }))
    },
    unregister() {
      this.popup?.detach()
      this.popup = undefined
    },
    viewContract() {
      openPrivacyContract()
    },
    agree(event) {
      // 基础库在 bindagreeprivacyauthorization 之后校验本次点击的按钮 id。
      this.popup?.decide({ event: 'agree', buttonId: event.currentTarget.id })
    },
    disagree() {
      this.popup?.decide({ event: 'disagree' })
    },
    stopScroll() {},
  },
})
