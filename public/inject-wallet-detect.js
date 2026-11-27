;(() => {
  const token = document.currentScript?.dataset.ghostchatToken
  if (!token) return
  let provider
  try {
    if (window.ethereum) provider = 'ethereum'
    else if (window.phantom?.solana || window.solana?.isPhantom) provider = 'phantom'
    else if (window.solana) provider = 'solana'
    else if (window.web3) provider = 'web3'
  } catch {
    // A page-controlled provider getter may throw.
  }
  window.postMessage({ type: 'ghostchat-wallet-context', token, provider }, window.location.origin)
})()
