type PrivacyDecision = { event: 'agree'; buttonId: string } | { event: 'disagree' }
export type PrivacyResolve = (decision: PrivacyDecision) => void

let pending: PrivacyResolve[] = []
let showPopup: ((visible: boolean) => void) | undefined

export function requestPrivacyAuthorization(resolve: PrivacyResolve): void {
  pending.push(resolve)
  showPopup?.(true)
}

export function attachPrivacyPopup(setVisible: (visible: boolean) => void) {
  showPopup?.(false)
  showPopup = setVisible
  setVisible(pending.length > 0)

  return {
    detach() {
      if (showPopup === setVisible) showPopup = undefined
    },
    decide(decision: PrivacyDecision) {
      if (showPopup !== setVisible || pending.length === 0) return

      const requests = pending
      pending = []
      for (const resolve of requests) resolve(decision)
      if (showPopup === setVisible && pending.length === 0) setVisible(false)
    },
  }
}

export function openPrivacyContract(): void {
  wx.openPrivacyContract({
    fail: () => wx.showToast({ title: '暂时无法打开隐私保护指引，请稍后再试。', icon: 'none' }),
  })
}
