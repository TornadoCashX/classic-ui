/* eslint-disable no-console */
import Web3 from 'web3'

import networkConfig from '@/networkConfig'
import { checkMainnetRpcHealth } from '@/utils/rpcHealth'

const getFirstRpcs = (acc, [netId, { rpcUrls }]) => {
  const [rpc] = Object.values(rpcUrls)

  acc[netId] = {
    rpc: { ...rpc, source: 'default' }
  }

  return acc
}

const rpcData = Object.entries(networkConfig).reduce(getFirstRpcs, {})

export const state = () => {
  return {
    ...rpcData,
    isActiveNotification: {
      first: true,
      second: true,
      third: true
    }
  }
}

export const getters = {
  getRpc: (state) => (netId) => {
    return state[`netId${netId}`].rpc
  },
  currentRpc: (state, getters, rootState) => {
    const netId = rootState.metamask.netId
    return state[`netId${netId}`].rpc
  }
}

export const mutations = {
  SAVE_RPC(state, { netId, name, url, source }) {
    this._vm.$set(state[`netId${netId}`], 'rpc', {
      name,
      url,
      source: source || (name === 'custom' ? 'custom' : 'default')
    })
  },
  DISABLE_NOTIFICATION(state, { key }) {
    this._vm.$set(state, 'isActiveNotification', { ...state.isActiveNotification, [key]: false })
  }
}

export const actions = {
  disableNotification({ commit }, params) {
    commit('DISABLE_NOTIFICATION', params)
  },
  async checkCurrentRpc({ dispatch, getters, rootGetters }) {
    const netId = rootGetters['metamask/netId']
    if (netId !== 1) {
      await dispatch('preselectRpc', { netId: 1, isEthRpc: true })
    }
    await dispatch('preselectRpc', { netId })
  },
  async preselectRpc({ getters, commit, dispatch }, { netId, isEthRpc = false }) {
    const savedRpc = getters.getRpc(netId)
    const isCustom = savedRpc.source === 'custom' || savedRpc.name === 'custom'
    const savedHealth = await dispatch('checkRpc', { ...savedRpc, netId, isEthRpc, isCustom })

    if (savedHealth.isValid) {
      if (isCustom && savedRpc.source !== 'custom') {
        commit('SAVE_RPC', { ...savedRpc, netId, source: 'custom' })
      }
      return savedHealth
    }

    // A custom endpoint is an explicit user/privacy choice. Never replace it
    // with a predefined candidate behind the user's back.
    if (isCustom) {
      throw new Error(savedHealth.error || this.app.i18n.t('rpcIsDown'))
    }

    const { rpcUrls } = networkConfig[`netId${netId}`]
    const entries = Object.entries(rpcUrls)
    let degradedFallback = null
    // Probe in configured priority order and stop at the first healthy node.
    // This avoids simultaneously disclosing one failed lookup to every public
    // provider. Degraded nodes are remembered only if no healthy node exists.
    for (const [id, { name, url }] of entries) {
      if (url === savedRpc.url) continue
      const health = await dispatch('checkRpc', { id, name, url, netId, isEthRpc, isCustom: false })
      const result = { ...health, name, url }
      if (!result.isValid) {
        console.error('preselectRpc', result.url, result.error)
        continue
      }
      if (result.quality === 'healthy') {
        commit('SAVE_RPC', { netId, name: result.name, url: result.url })
        return result
      }
      if (!degradedFallback) degradedFallback = result
    }
    if (degradedFallback) {
      commit('SAVE_RPC', { netId, name: degradedFallback.name, url: degradedFallback.url })
      return degradedFallback
    }
    throw new Error(this.app.i18n.t('rpcSelectError'))
  },
  async checkRpc(_, { id = 'rpc', url, netId, isEthRpc = false }) {
    if (Number(netId) === 1) {
      if (!url) {
        return { id, url, isValid: false, quality: 'invalid', error: this.app.i18n.t('rpcIsDown') }
      }
      const health = await checkMainnetRpcHealth(url, {
        id,
        ...(networkConfig.netId1.rpcHealth || {})
      })
      if (health.isValid) return { ...health, isValid: true, error: null }
      const error =
        health.error === 'wrong-chain'
          ? this.app.i18n.t('thisRpcIsForDifferentNetwork')
          : this.app.i18n.t('rpcIsDown')
      return { ...health, isValid: false, error }
    }

    try {
      const web3 = new Web3(url)
      const chainId = await web3.eth.getChainId()
      const isCurrent = Number(chainId) === Number(netId)

      if (isEthRpc || isCurrent) {
        return { id, url, isValid: true, quality: 'healthy', error: null }
      } else {
        return {
          id,
          url,
          isValid: false,
          quality: 'invalid',
          error: this.app.i18n.t('thisRpcIsForDifferentNetwork')
        }
      }
    } catch (e) {
      console.error('checkRpc', e)
      return { id, url, isValid: false, quality: 'invalid', error: this.app.i18n.t('rpcIsDown') }
    }
  }
}
