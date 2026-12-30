import networkConfig from '@/networkConfig'
import { getInjectedWalletRegistry, LEGACY_INJECTED_UUID } from '@/services/injectedWallets'
const { hexToNumber } = require('web3-utils')

const checkProvider = async ({ store, accounts, chainId, payload }) => {
  if (accounts.length === 0) {
    // Wallet is locked or the user has not connected any accounts
    return
  }

  if (!networkConfig[`netId${chainId}`]) {
    await store.dispatch('metamask/checkMismatchNetwork', chainId)
    return
  }

  await store.dispatch('metamask/initialize', payload)
}

const providerMiddleware = async ({ store }) => {
  try {
    const providerName = window.localStorage.getItem('provider')

    if (providerName === 'walletConnect') {
      // WalletConnect was removed. Drop any legacy session instead of
      // attempting to reconnect it.
      window.localStorage.removeItem('provider')
      window.localStorage.removeItem('walletconnect')
      window.localStorage.removeItem('walletconnectTimeStamp')
      return
    }

    if (providerName) {
      let payload
      if (providerName === 'injected') {
        payload = {
          providerName: 'injected',
          walletUuid: window.localStorage.getItem('walletUuid'),
          walletRdns: window.localStorage.getItem('walletRdns')
        }
      } else if (providerName === 'metamask') {
        // One-time migration for browsers that saved the old hard-coded name.
        payload = { providerName: 'injected', walletRdns: 'io.metamask' }
      } else {
        // Old trustwallet/imtoken/generic/mobileWallet values have no reliable
        // rdns. They can only resume through the legacy fallback entry.
        payload = { providerName: 'injected' }
      }

      const registry = getInjectedWalletRegistry()
      let wallet
      if (providerName === 'metamask') {
        // Prefer the modern MetaMask announcement, then migrate an older
        // injected MetaMask via the legacy entry instead of logging it out.
        wallet = await registry.waitFor({
          rdns: payload.walletRdns,
          timeout: 400
        })
        if (!wallet) {
          wallet = await registry.waitFor({ uuid: LEGACY_INJECTED_UUID, timeout: 100 })
        }
      } else if (providerName === 'injected') {
        wallet = await registry.waitFor({
          uuid: payload.walletUuid,
          rdns: payload.walletRdns,
          timeout: 400
        })
      } else {
        // Old generic/mobile names had no reliable rdns. They can only resume
        // when no EIP-6963 provider replaced window.ethereum.
        wallet = await registry.waitFor({ uuid: LEGACY_INJECTED_UUID, timeout: 400 })
      }

      if (!wallet) {
        console.warn('Saved browser wallet is unavailable; user must reconnect')
        window.localStorage.removeItem('provider')
        window.localStorage.removeItem('walletUuid')
        window.localStorage.removeItem('walletRdns')
        return
      }

      // Record the discovered provider before the unsupported-chain check.
      // checkMismatchNetwork resolves the provider from this selection.
      store.commit('metamask/SELECT_INJECTED_WALLET', {
        uuid: wallet.info.uuid,
        rdns: wallet.info.rdns
      })
      const provider = wallet.provider
      const accounts = await provider.request({ method: 'eth_accounts' })
      const chainId = hexToNumber(await provider.request({ method: 'eth_chainId' }))

      await checkProvider({
        store,
        accounts,
        chainId,
        payload: {
          providerName: 'injected',
          walletUuid: wallet.info.uuid,
          walletRdns: wallet.info.rdns
        }
      })
    } else {
      const storedNetId = window.localStorage.getItem('netId')

      if (networkConfig[`netId${storedNetId}`]) {
        await store.dispatch('metamask/onNetworkChanged', { netId: Number(storedNetId) })
      }
    }
  } catch (err) {
    console.error(`Provider container has error: ${err.message}`)
  }
}

export default providerMiddleware
