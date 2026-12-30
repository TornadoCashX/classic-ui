/* eslint-disable no-console */
import { toWei, fromWei, toBN } from 'web3-utils'
import { TornadoFeeOracleV4, TornadoFeeOracleV5 } from '@tornado/tornado-oracles'
import { defaultWithdrawalGasLimit } from '@tornado/tornado-oracles/lib/config'
import { configureMainnetGasOracle } from '@/utils/gasOracle'
import { sameWithdrawalIdentity } from '@/utils/withdrawalBinding'

// Glamsterdam (EIP-8037): Mainnet gas of a withdrawal to a never-used address (same table as the relayer)
const mainnetGas = { eth: 800000, dai: 950000, usdc: 950000, usdt: 950000, wbtc: 1100000, cdai: 1450000 }
export const state = () => {
  return {
    gasPriceParams: { gasPrice: toWei(toBN(50), 'gwei') },
    withdrawalNetworkFee: toBN(0),
    withdrawalFeeViaRelayer: toBN(0),
    withdrawalQuote: null,
    quoteStatus: 'idle', // idle | quoting | ready | error
    quoteError: null,
    quoteGeneration: 0
  }
}

export const getters = {
  oracle: (state, getters, rootState, rootGetters) => {
    const netId = Number(rootGetters['metamask/netId'])
    const { url: rpcUrl } = rootState.settings[`netId${netId}`].rpc
    const { gasPrices } = rootGetters['metamask/networkConfig']

    // Return old oracle for backwards compatibility, if chain is ETH Mainnet
    if (netId === 1) {
      return configureMainnetGasOracle(new TornadoFeeOracleV4(netId, rpcUrl, gasPrices))
    }
    return new TornadoFeeOracleV5(netId, rpcUrl, gasPrices)
  },
  getGasPriceParams: (state) => {
    return state.gasPriceParams
  },
  gasPrice: (state, getters) => {
    const { gasPrice, maxFeePerGas } = getters.getGasPriceParams
    return maxFeePerGas || gasPrice
  },
  gasPriceInGwei: (state, getters) => {
    return fromWei(getters.gasPrice, 'gwei')
  }
}

export const mutations = {
  SAVE_GAS_PARAMS(state, payload) {
    state.gasPriceParams = payload
  },
  SAVE_WITHDRAWAL_NETWORK_FEE(state, gasFee) {
    state.withdrawalNetworkFee = gasFee
  },
  SAVE_WITHDRAWAL_FEE_VIA_RELAYER(state, fee) {
    state.withdrawalFeeViaRelayer = fee
  },
  SET_WITHDRAWAL_QUOTE_REQUEST(state, { generation }) {
    state.quoteGeneration = generation
    state.quoteStatus = 'quoting'
    state.quoteError = null
    state.withdrawalQuote = null
    state.withdrawalNetworkFee = toBN(0)
    state.withdrawalFeeViaRelayer = toBN(0)
  },
  SET_WITHDRAWAL_QUOTE_SUCCESS(state, quote) {
    state.withdrawalQuote = quote
    state.quoteStatus = 'ready'
    state.quoteError = null
    state.withdrawalNetworkFee = toBN(quote.networkFee)
    state.withdrawalFeeViaRelayer = toBN(quote.fee)
  },
  SET_WITHDRAWAL_QUOTE_FAILURE(state, message) {
    state.withdrawalQuote = null
    state.quoteStatus = 'error'
    state.quoteError = message
    state.withdrawalNetworkFee = toBN(0)
    state.withdrawalFeeViaRelayer = toBN(0)
  },
  INVALIDATE_WITHDRAWAL_QUOTE(state) {
    state.quoteGeneration += 1
    state.withdrawalQuote = null
    state.quoteStatus = 'idle'
    state.quoteError = null
    state.withdrawalNetworkFee = toBN(0)
    state.withdrawalFeeViaRelayer = toBN(0)
  }
}

export const actions = {
  async fetchGasPrice({ getters, dispatch, commit, rootGetters }) {
    const { pollInterval } = rootGetters['metamask/networkConfig']

    try {
      const gasPriceParams = await getters.oracle.getGasPriceParams()
      commit('SAVE_GAS_PARAMS', gasPriceParams)
    } catch (e) {
      console.error('fetchGasPrice', e)
    } finally {
      setTimeout(() => dispatch('fetchGasPrice'), 2000 * pollInterval)
    }
  },
  setDefaultGasPrice({ commit, rootGetters }) {
    const { gasPrices } = rootGetters['metamask/networkConfig']
    commit('SAVE_GAS_PARAMS', { gasPrice: toWei(gasPrices?.fast?.toFixed(9) || 0, 'gwei') })
  },
  // Builds a fresh, immutable quote for proof generation. This action never
  // reads or writes the cached preview fee in state.withdrawalFeeViaRelayer.
  async buildWithdrawalQuote({ getters, rootGetters, rootState }, { tx, expected } = {}) {
    const feePercent = rootState.relayer.selectedRelayer.tornadoServiceFee
    const relayerAddress = rootState.relayer.selectedRelayer.address
    const relayerUrl = rootState.relayer.selectedRelayer.url
    const netId = Number(rootGetters['metamask/netId'])
    const { currency, amount } = rootState.application.selectedStatistic
    const nativeCurrency = rootGetters['metamask/nativeCurrency']
    const { decimals } = rootGetters['metamask/networkConfig'].tokens[currency]
    if (expected && !sameWithdrawalIdentity({ currency, amount, netId }, expected)) {
      throw new Error('Selected withdrawal changed. Please reload the note and request a new quote.')
    }
    const isCustomRefund = Boolean(rootState.application.isEthToReceiveCustom)
    const selectedRefund = toBN(rootState.application.ethToReceive || 0)
    if (netId === 1) defaultWithdrawalGasLimit[1] = mainnetGas[currency.toLowerCase()]

    const withdrawalGas = await getters.oracle.getGas(tx, 'user_withdrawal')
    let refund = toBN(0)
    let defaultRefund = toBN(0)
    if (currency !== nativeCurrency) {
      defaultRefund = toBN(await getters.oracle.calculateRefundInETH(currency.toLowerCase()))
      refund = isCustomRefund ? selectedRefund : defaultRefund
    }

    const withdrawalFee = await getters.oracle.calculateWithdrawalFeeViaRelayer(
      'user_withdrawal',
      tx,
      feePercent,
      currency.toLowerCase(),
      amount,
      decimals,
      refund.toString(10),
      rootState.price.prices[currency.toLowerCase()]
    )

    return Object.freeze({
      relayerAddress,
      relayerUrl,
      netId,
      currency,
      amount,
      refund: refund.toString(10),
      defaultRefund: defaultRefund.toString(10),
      fee: toBN(withdrawalFee).toString(10),
      networkFee: toBN(withdrawalGas).toString(10)
    })
  },
  // The only public entry point for producing a quote. A new request
  // immediately invalidates the previous quote; failures leave no usable
  // quote behind, and superseded requests can neither commit nor clear state.
  async requestWithdrawalQuote({ state, commit, dispatch, rootState, rootGetters }, { tx, expected } = {}) {
    const generation = state.quoteGeneration + 1
    commit('SET_WITHDRAWAL_QUOTE_REQUEST', { generation })

    try {
      const quote = await dispatch('buildWithdrawalQuote', { tx, expected })
      if (generation !== state.quoteGeneration) return null
      commit('SET_WITHDRAWAL_QUOTE_SUCCESS', quote)
      if (quote.currency !== rootGetters['metamask/nativeCurrency']) {
        // Keep the default reference fresh, but never overwrite a custom
        // ETH-purchase value. These mutations happen only for the current
        // generation, so a stale quote cannot alter the application state.
        commit(
          'application/SAVE_DEFAULT_ETH_TO_RECEIVE',
          { ethToReceive: quote.defaultRefund },
          { root: true }
        )
        if (!rootState.application.isEthToReceiveCustom) {
          commit('application/SAVE_ETH_TO_RECEIVE', { ethToReceive: quote.refund }, { root: true })
        }
      }
      return quote
    } catch (e) {
      if (generation === state.quoteGeneration) {
        commit('SET_WITHDRAWAL_QUOTE_FAILURE', (e && e.message) || String(e))
      }
      throw e
    }
  },
  invalidateWithdrawalQuote({ commit }) {
    commit('INVALIDATE_WITHDRAWAL_QUOTE')
  },
  // Kept for the UI preview. The returned quote is fresh; the Vuex state is
  // only a display cache and must never be used as proof input.
  async calculateWithdrawalFeeViaRelayer({ dispatch }, { tx } = {}) {
    try {
      return await dispatch('requestWithdrawalQuote', { tx })
    } catch (e) {
      console.error('calculateWithdrawalFeeViaRelayer', e)
      return null
    }
  }
}
