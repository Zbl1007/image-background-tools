import { attachPrivacyPopup, requestPrivacyAuthorization } from '../miniprogram/services/privacy'

test('pending privacy requests follow the current tab and share its decision', () => {
  const first = vi.fn()
  const second = vi.fn()
  const showFirstTab = vi.fn()
  const showSecondTab = vi.fn()

  requestPrivacyAuthorization(first)
  const firstTab = attachPrivacyPopup(showFirstTab)
  expect(showFirstTab).toHaveBeenLastCalledWith(true)
  requestPrivacyAuthorization(second)
  firstTab.detach()

  const secondTab = attachPrivacyPopup(showSecondTab)
  expect(showSecondTab).toHaveBeenLastCalledWith(true)
  firstTab.decide({ event: 'disagree' })
  expect(first).not.toHaveBeenCalled()
  expect(second).not.toHaveBeenCalled()

  const decision = { event: 'agree', buttonId: 'privacy-agree-button' } as const
  secondTab.decide(decision)
  expect(first).toHaveBeenCalledExactlyOnceWith(decision)
  expect(second).toHaveBeenCalledExactlyOnceWith(decision)
  expect(showSecondTab).toHaveBeenLastCalledWith(false)
  secondTab.detach()
})

test('refusing privacy authorization resolves the request and closes the popup', () => {
  const resolve = vi.fn()
  const showPopup = vi.fn()
  const popup = attachPrivacyPopup(showPopup)
  expect(showPopup).toHaveBeenLastCalledWith(false)

  requestPrivacyAuthorization(resolve)
  expect(showPopup).toHaveBeenLastCalledWith(true)
  popup.decide({ event: 'disagree' })
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ event: 'disagree' })
  expect(showPopup).toHaveBeenLastCalledWith(false)
  popup.detach()
})
