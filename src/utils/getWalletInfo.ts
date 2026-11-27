import { browser } from 'wxt/browser'

const providers = ['ethereum', 'phantom', 'solana', 'web3'] as const
type Provider = (typeof providers)[number]

export interface WalletInfo {
  isDetected: boolean
  provider?: Provider
}

function isProvider(value: unknown): value is Provider {
  return providers.some((provider) => provider === value)
}

export function observeWalletInfo(onResult: (info: WalletInfo) => void) {
  const token = crypto.randomUUID()
  const script = document.createElement('script')
  script.src = browser.runtime.getURL('/inject-wallet-detect.js')
  script.dataset.ghostchatToken = token

  const stop = () => {
    window.clearTimeout(timeout)
    window.removeEventListener('message', receive)
    script.remove()
  }
  function receive(event: MessageEvent<unknown>) {
    if (
      event.source !== window ||
      event.origin !== window.location.origin ||
      !event.data ||
      typeof event.data !== 'object' ||
      !('token' in event.data) ||
      event.data.token !== token ||
      !('type' in event.data) ||
      event.data.type !== 'ghostchat-wallet-context'
    )
      return
    const provider = 'provider' in event.data ? event.data.provider : undefined
    stop()
    onResult(isProvider(provider) ? { isDetected: true, provider } : { isDetected: false })
  }

  const timeout = window.setTimeout(stop, 1000)
  script.onerror = stop
  window.addEventListener('message', receive)
  document.documentElement.append(script)
  return stop
}
