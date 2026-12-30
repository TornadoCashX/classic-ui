/* eslint-disable no-console */
import BN from 'bignumber.js'
import { hexToNumber, numberToHex } from 'web3-utils'
import { SnackbarProgrammatic as Snackbar } from 'buefy'

import { PROVIDERS } from '@/constants'
import networkConfig from '@/networkConfig'
import { getInjectedWalletRegistry } from '@/services/injectedWallets'

const { toChecksumAddress } = require('web3-utils')

const state = () => {
  return {
    netId: 1,
    walletName: '',
    ethBalance: '0',
    ethAccount: null,
    providerConfig: {},
    providerName: null,
    discoveredWallets: [],
    selectedWalletUuid: null,
    selectedWalletRdns: null,
    isInitialized: false,
    mismatchNetwork: false
  }
}

const getters = {
  isPartialSupport(state, getters) {
    if (state.providerName === 'injected') {
      const selected = getters.selectedWallet
      return !selected || selected.rdns !== 'io.metamask'
    }
    return Boolean(state.providerConfig.isPartialSupport)
  },
  hasEthAccount(state) {
    return state.ethAccount !== null
  },
  mismatchNetwork(state) {
    return state.mismatchNetwork
  },
  netId(state) {
    return state.netId
  },
  networkName(state) {
    return networkConfig[`netId${state.netId}`].networkName
  },
  currency(state) {
    return networkConfig[`netId${state.netId}`].currencyName
  },
  nativeCurrency(state) {
    return networkConfig[`netId${state.netId}`].nativeCurrency
  },
  selectedWallet(state) {
    return (
      state.discoveredWallets.find((wallet) => wallet.uuid === state.selectedWalletUuid) ||
      state.discoveredWallets.find((wallet) => wallet.rdns === state.selectedWalletRdns) ||
      null
    )
  },
  networkConfig(state) {
    const conf = networkConfig[`netId${state.netId}`]
    return conf || networkConfig.netId1
  },
  getEthereumProvider: (state) => (selection = {}) => {
    const wallet = getInjectedWalletRegistry().find({
      uuid: selection.uuid || state.selectedWalletUuid,
      rdns: selection.rdns || state.selectedWalletRdns
    })
    if (wallet) return wallet.provider

    if (selection.uuid || selection.rdns || state.selectedWalletUuid || state.selectedWalletRdns) {
      throw new Error('Selected browser wallet is unavailable. Please reconnect it.')
    }

    throw new Error('No EIP-1193 browser wallet is available.')
  },
  isLoggedIn: (state, getters) => {
    return !!state.providerName && getters.hasEthAccount
  }
}

const mutations = {
  IDENTIFY(state, ethAccount) {
    state.ethAccount = ethAccount
  },
  SET_NET_ID(state, netId) {
    netId = parseInt(netId, 10)
    window.localStorage.setItem('netId', netId)

    state.netId = netId
  },
  SET_MISMATCH_NETWORK(state, payload) {
    state.mismatchNetwork = payload
  },
  SAVE_BALANCE(state, ethBalance) {
    state.ethBalance = ethBalance
  },
  SET_WALLET_NAME(state, walletName) {
    state.walletName = walletName
  },
  SET_PROVIDER_NAME(state, providerName) {
    state.providerName = providerName
    state.providerConfig = PROVIDERS[providerName] || {}
    window.localStorage.setItem('provider', providerName)
  },
  SET_DISCOVERED_WALLETS(state, wallets) {
    // Never put EIP-1193 provider instances into Vuex or persisted storage.
    state.discoveredWallets = (wallets || []).map(({ uuid, name, icon, rdns }) => ({
      uuid,
      name,
      icon,
      rdns
    }))
  },
  SELECT_INJECTED_WALLET(state, selection) {
    state.selectedWalletUuid = selection?.uuid || null
    state.selectedWalletRdns = selection?.rdns || null

    if (state.selectedWalletUuid) {
      window.localStorage.setItem('walletUuid', state.selectedWalletUuid)
    } else {
      window.localStorage.removeItem('walletUuid')
    }
    if (state.selectedWalletRdns) {
      window.localStorage.setItem('walletRdns', state.selectedWalletRdns)
    } else {
      window.localStorage.removeItem('walletRdns')
    }
  },
  CLEAR_PROVIDER(state) {
    state.providerName = null
    state.providerConfig = {}
    state.selectedWalletUuid = null
    state.selectedWalletRdns = null
  },
  SET_INITIALIZED(state, initialized) {
    state.isInitialized = initialized
  }
}

let activeProviderListeners = []

const detachProviderListeners = () => {
  activeProviderListeners.forEach(({ provider, event, handler }) => {
    if (typeof provider?.removeListener === 'function') {
      try {
        provider.removeListener(event, handler)
      } catch (err) {
        console.warn(`Failed to remove ${event} listener`, err)
      }
    }
  })
  activeProviderListeners = []
}

const attachProviderListener = (provider, event, handler) => {
  provider.on(event, handler)
  activeProviderListeners.push({ provider, event, handler })
}

// nuxt-web3-provider attaches its own reload listeners inside initProvider.
// Give it a facade whose listeners are tracked too, so an inactive wallet can
// never reload the page after the user has switched to another provider.
const createManagedProvider = (provider) => {
  const facade = {
    request: (...args) => provider.request(...args),
    on: (event, handler) => {
      attachProviderListener(provider, event, handler)
      return facade
    }
  }

  ;['injectedRequest', 'enable', 'sendAsync', 'send'].forEach((method) => {
    if (typeof provider[method] === 'function') {
      facade[method] = (...args) => provider[method](...args)
    }
  })

  return facade
}

const actions = {
  async initialize({ dispatch, commit, getters, rootState, rootGetters }, payload) {
    await dispatch('askPermission', payload)

    dispatch('governance/gov/checkActiveProposals', {}, { root: true })
  },
  onSetInitializeData({ commit, dispatch, state }, isMismatch) {
    if (isMismatch) {
      commit('IDENTIFY', null)
      commit('SET_INITIALIZED', false)
    } else {
      const providerName = window.localStorage.getItem('provider')

      if (providerName && !state.isInitialized) {
        dispatch('initialize', {
          providerName,
          walletUuid: window.localStorage.getItem('walletUuid'),
          walletRdns: window.localStorage.getItem('walletRdns')
        })
      }
    }

    commit('SET_MISMATCH_NETWORK', isMismatch)
  },
  async checkMismatchNetwork({ state, dispatch, getters }, providerNetId) {
    try {
      const provider = getters.getEthereumProvider()
      const chainId = await provider.request({ method: 'eth_chainId' })
      const walletNetId = typeof providerNetId === 'undefined' ? hexToNumber(chainId) : Number(providerNetId)
      // Compare the wallet's chain with the application network. The caller's
      // providerNetId is the chain reported by the wallet, not the desired app
      // network; comparing the two provider values always produced false.
      const isMismatch = Number(state.netId) !== walletNetId

      await dispatch('onSetInitializeData', isMismatch)
    } catch (err) {
      console.warn('Unable to check injected wallet network', err.message)
    }
  },
  async sendTransaction(
    { dispatch, state, rootGetters },
    { method, params, watcherParams, isAwait = true, isSaving = true, eipDisable = false }
  ) {
    try {
      const { ethAccount, netId } = state
      const gasParams = { ...rootGetters['fees/getGasPriceParams'] }
      if (Number(netId) === 1 && gasParams.maxFeePerGas) {
        // Mainnet: leave room for base fee growth, maxFeePerGas = 2 * baseFee + tip
        const baseFee = BN(gasParams.maxFeePerGas).minus(gasParams.maxPriorityFeePerGas)
        gasParams.maxFeePerGas = '0x' + baseFee.plus(gasParams.maxFeePerGas).toString(16)
      } else if (Number(netId) === 1) {
        // Mainnet without an EIP-1559 estimate: no legacy gasPrice, the wallet sets EIP-1559 fees itself
        delete gasParams.gasPrice
      }

      const callParams = {
        method,
        params: [
          {
            value: '0x00',
            from: ethAccount,
            ...params,
            ...gasParams
          }
        ]
      }

      dispatch('loading/showConfirmLoader', {}, { root: true })

      const txHash = await this.$provider.sendRequest(callParams)

      dispatch(
        'loading/changeText',
        { message: this.app.i18n.t('waitUntilTransactionIsMined') },
        { root: true }
      )

      const activeWatcher = () =>
        dispatch(
          'txHashKeeper/runTxWatcherWithNotifications',
          {
            ...watcherParams,
            txHash,
            isSaving,
            netId
          },
          { root: true }
        )

      if (isAwait) {
        await activeWatcher()
      } else {
        activeWatcher()
      }

      dispatch('loading/disable', {}, { root: true })

      return txHash
    } catch (err) {
      if (err.message.includes('EIP-1559')) {
        return await dispatch('sendTransaction', {
          method,
          params,
          watcherParams,
          isAwait,
          isSaving,
          eipDisable: true
        })
      } else {
        throw new Error(this.app.i18n.t('rejectedRequest', { description: state.walletName }))
      }
    } finally {
      dispatch('loading/disable', {}, { root: true })
    }
  },
  async getEncryptionPublicKey({ state }) {
    try {
      const { ethAccount } = state

      const callParams = {
        method: 'eth_getEncryptionPublicKey',
        params: [ethAccount]
      }

      const key = await this.$provider.sendRequest(callParams)
      return key
    } catch (err) {
      let errorMessage = 'decryptFailed'

      if (err.message.includes('Trezor')) {
        errorMessage = 'trezorNotSupported'
      } else if (err.message.includes('Ledger')) {
        errorMessage = 'ledgerNotSupported'
      }

      const isRejected = err.message.includes(
        'MetaMask EncryptionPublicKey: User denied message EncryptionPublicKey.'
      )

      if (isRejected) {
        throw new Error(this.app.i18n.t('rejectedRequest', { description: state.walletName }))
      }

      throw new Error(this.app.i18n.t(errorMessage))
    }
  },
  async ethDecrypt({ state }, hexData) {
    try {
      const { ethAccount } = state

      const callParams = {
        method: 'eth_decrypt',
        params: [hexData, ethAccount]
      }

      const encryptedData = await this.$provider.sendRequest(callParams)
      return encryptedData
    } catch (err) {
      throw new Error(`Method ethDecrypt has error: ${err.message}`)
    }
  },
  async onAccountsChanged({ dispatch, commit }, { newAccount }) {
    if (newAccount) {
      const account = toChecksumAddress(newAccount)
      commit('IDENTIFY', account)
      await dispatch('updateAccountBalance')
    } else {
      await dispatch('onLogOut')
    }
  },
  onLogOut({ commit, dispatch }) {
    detachProviderListeners()
    commit('IDENTIFY', null)
    dispatch('clearProvider')
    commit('SET_INITIALIZED', false)
  },
  async networkChangeHandler({ state, dispatch }, params) {
    try {
      if (state.isInitialized) {
        await dispatch('switchNetwork', params)
      }
      await dispatch('onNetworkChanged', params)
    } catch (err) {
      console.error('networkChangeHandler', err.message)
    }
  },
  async onNetworkChanged({ state, getters, commit, dispatch }, { netId }) {
    dispatch('checkMismatchNetwork', netId)

    if (netId !== 'loading' && Number(state.netId) !== Number(netId)) {
      try {
        if (!networkConfig[`netId${netId}`]) {
          dispatch('clearProvider')

          Snackbar.open({
            message: this.app.i18n.t('currentNetworkIsNotSupported'),
            type: 'is-primary',
            position: 'is-top',
            actionText: 'OK',
            indefinite: true
          })
          throw new Error(this.app.i18n.t('currentNetworkIsNotSupported'))
        }

        commit('SET_NET_ID', netId)
        await dispatch('application/setNativeCurrency', { netId }, { root: true })

        // TODO what if all rpc failed
        await dispatch('settings/checkCurrentRpc', {}, { root: true })

        dispatch('application/updateSelectEvents', {}, { root: true })

        if (getters.isLoggedIn) {
          await dispatch('updateAccountBalance')
        }
      } catch (e) {
        throw new Error(e.message)
      }
    }
  },
  async updateAccountBalance({ state, commit }, account = '') {
    try {
      const address = account || state.ethAccount
      if (!address) {
        return 0
      }

      const balance = await this.$provider.getBalance({ address })
      commit('SAVE_BALANCE', balance)
      return balance
    } catch (err) {
      console.error(`updateAccountBalance has error ${err.message}`)
    }
  },
  clearProvider({ commit }) {
    detachProviderListeners()
    commit('CLEAR_PROVIDER')

    window.localStorage.removeItem('provider')
    window.localStorage.removeItem('walletUuid')
    window.localStorage.removeItem('walletRdns')
    window.localStorage.removeItem('network')
  },
  async askPermission({ commit, dispatch, getters, rootGetters }, { walletUuid, walletRdns }) {
    try {
      const selectedWallet = getInjectedWalletRegistry().find({ uuid: walletUuid, rdns: walletRdns })
      if (!selectedWallet) {
        throw new Error('Selected browser wallet is unavailable. Please reconnect it.')
      }

      commit('SELECT_INJECTED_WALLET', {
        uuid: selectedWallet.info.uuid,
        rdns: selectedWallet.info.rdns
      })
      commit('SET_PROVIDER_NAME', 'injected')
      commit('SET_WALLET_NAME', selectedWallet.info.name)

      detachProviderListeners()
      const provider = createManagedProvider(getters.getEthereumProvider())
      const address = await this.$provider.initProvider(provider, {})

      if (!address) {
        throw new Error('lockedMetamask')
      }

      commit('IDENTIFY', address)

      const netId = await dispatch('checkNetworkVersion')

      // Mark the session active before onNetworkChanged triggers the
      // checkMismatchNetwork → onSetInitializeData path.
      commit('SET_INITIALIZED', true)
      await dispatch('onNetworkChanged', { netId })

      const { url } = rootGetters['settings/currentRpc']
      this.$provider.initWeb3(url)

      await dispatch('updateAccountBalance', address)

      if (typeof provider.on === 'function') {
        attachProviderListener(provider, 'chainChanged', (chainId) => {
          dispatch('onNetworkChanged', { netId: hexToNumber(chainId) })
        })
        attachProviderListener(provider, 'accountsChanged', ([newAccount]) => {
          dispatch('onAccountsChanged', { newAccount })
        })
      }

      return { netId, ethAccount: address }
    } catch (err) {
      detachProviderListeners()
      await dispatch('onLogOut')
      throw new Error(`method askPermission has error: ${err.message}`)
    }
  },
  async switchNetwork({ dispatch }, { netId }) {
    try {
      await this.$provider.sendRequest({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: numberToHex(netId) }]
      })
    } catch (err) {
      // This error indicates that the chain has not been added to MetaMask.
      if (err.message.includes('wallet_addEthereumChain')) {
        return dispatch('addNetwork', { netId })
      }

      throw new Error(err.message)
    }
  },
  async addNetwork(_, { netId }) {
    const METAMASK_LIST = {
      56: {
        chainId: '0x38',
        chainName: 'Binance Smart Chain Mainnet',
        rpcUrls: ['https://bscrpc.com'],
        nativeCurrency: {
          name: 'Binance Chain Native Token',
          symbol: 'BNB',
          decimals: 18
        },
        blockExplorerUrls: ['https://bscscan.com']
      },
      10: {
        chainId: '0xa',
        chainName: 'Optimism',
        rpcUrls: ['https://mainnet.optimism.io/'],
        nativeCurrency: {
          name: 'Ether',
          symbol: 'ETH',
          decimals: 18
        },
        blockExplorerUrls: ['https://optimistic.etherscan.io']
      },
      100: {
        chainId: '0x64',
        chainName: 'Gnosis',
        rpcUrls: ['https://rpc.gnosischain.com'],
        nativeCurrency: {
          name: 'xDAI',
          symbol: 'xDAI',
          decimals: 18
        },
        blockExplorerUrls: ['https://gnosisscan.io']
      },
      137: {
        chainId: '0x89',
        chainName: 'Polygon Mainnet',
        rpcUrls: ['https://polygon-rpc.com'],
        nativeCurrency: {
          name: 'MATIC',
          symbol: 'MATIC',
          decimals: 18
        },
        blockExplorerUrls: ['https://polygonscan.com']
      },
      42161: {
        chainId: '0xA4B1',
        chainName: 'Arbitrum One',
        rpcUrls: ['https://arb1.arbitrum.io/rpc'],
        nativeCurrency: {
          name: 'Ether',
          symbol: 'ETH',
          decimals: 18
        },
        blockExplorerUrls: ['https://arbiscan.io']
      },
      43114: {
        chainId: '0xA86A',
        chainName: 'Avalanche C-Chain',
        rpcUrls: ['https://api.avax.network/ext/bc/C/rpc'],
        nativeCurrency: {
          name: 'Avalanche',
          symbol: 'AVAX',
          decimals: 18
        },
        blockExplorerUrls: ['https://snowtrace.io']
      }
    }

    if (METAMASK_LIST[netId]) {
      await this.$provider.sendRequest({
        method: 'wallet_addEthereumChain',
        params: [METAMASK_LIST[netId]]
      })
    }
  },
  async checkNetworkVersion() {
    try {
      const id = Number(
        await this.$provider.sendRequest({
          method: 'eth_chainId',
          params: []
        })
      )

      return id
    } catch (err) {
      throw new Error(err.message)
    }
  }
}

export default {
  namespaced: true,
  state,
  getters,
  mutations,
  actions
}
