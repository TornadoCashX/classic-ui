/* eslint-disable require-await */
import networkConfig from '@/networkConfig'
import { actions, mutations } from '@/store/settings'

const i18n = { t: (key) => key }

describe('startup RPC selection policy', () => {
  test('a failed custom RPC is never replaced by predefined candidates', async () => {
    const custom = { name: 'custom', url: 'https://private-rpc.example', source: 'custom' }
    const dispatch = jest.fn(async (type, payload) => {
      if (type === 'checkRpc') return { ...payload, isValid: false, quality: 'invalid', error: 'RPC is down' }
      throw new Error(`unexpected dispatch ${type}`)
    })
    const commit = jest.fn()
    const context = {
      getters: { getRpc: () => custom },
      dispatch,
      commit
    }

    await expect(
      actions.preselectRpc.call({ app: { i18n } }, context, { netId: 1, isEthRpc: false })
    ).rejects.toThrow('RPC is down')
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith(
      'checkRpc',
      expect.objectContaining({ url: custom.url, isCustom: true })
    )
    expect(commit).not.toHaveBeenCalled()
  })

  test('a healthy custom RPC remains selected', async () => {
    const custom = { name: 'custom', url: 'https://private-rpc.example' }
    const dispatch = jest.fn(async (type, payload) => ({ ...payload, isValid: true, quality: 'degraded' }))
    const commit = jest.fn()
    const context = { getters: { getRpc: () => custom }, dispatch, commit }

    await actions.preselectRpc.call({ app: { i18n } }, context, { netId: 1, isEthRpc: false })
    expect(commit).toHaveBeenCalledWith('SAVE_RPC', { ...custom, netId: 1, source: 'custom' })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  test('predefined candidates prefer healthy over degraded and never select invalid', async () => {
    const candidates = Object.entries(networkConfig.netId1.rpcUrls)
    const saved = { name: candidates[0][1].name, url: candidates[0][1].url, source: 'default' }
    const degradedUrl = candidates[1][1].url
    const healthyUrl = candidates[2][1].url
    const dispatch = jest.fn(async (type, payload) => {
      if (type !== 'checkRpc') throw new Error(`unexpected dispatch ${type}`)
      if (payload.url === saved.url) return { ...payload, isValid: false, quality: 'invalid' }
      if (payload.url === degradedUrl) return { ...payload, isValid: true, quality: 'degraded' }
      if (payload.url === healthyUrl) return { ...payload, isValid: true, quality: 'healthy' }
      return { ...payload, isValid: false, quality: 'invalid' }
    })
    const commit = jest.fn()
    const context = { getters: { getRpc: () => saved }, dispatch, commit }
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const selected = await actions.preselectRpc.call({ app: { i18n } }, context, {
        netId: 1,
        isEthRpc: false
      })
      expect(selected).toMatchObject({ url: healthyUrl, quality: 'healthy' })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit).toHaveBeenCalledWith('SAVE_RPC', {
        netId: 1,
        name: candidates[2][1].name,
        url: healthyUrl
      })
      // savedRpc is probed once; its duplicate predefined entry is skipped,
      // then one degraded candidate is checked before the healthy one.
      expect(dispatch).toHaveBeenCalledTimes(3)
      expect(dispatch).not.toHaveBeenCalledWith(
        'checkRpc',
        expect.objectContaining({ url: candidates[3][1].url })
      )
    } finally {
      error.mockRestore()
    }
  })

  test('all predefined candidates invalid produces the existing selection error', async () => {
    const saved = { name: 'saved', url: 'https://old.example', source: 'default' }
    const dispatch = jest.fn(async (type, payload) => ({ ...payload, isValid: false, quality: 'invalid' }))
    const commit = jest.fn()
    const context = { getters: { getRpc: () => saved }, dispatch, commit }
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(
        actions.preselectRpc.call({ app: { i18n } }, context, { netId: 1, isEthRpc: false })
      ).rejects.toThrow('rpcSelectError')
      expect(commit).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  test('SAVE_RPC records custom and default provenance', () => {
    const state = { netId1: { rpc: { name: 'old', url: 'old' } } }
    const vm = { $set: (object, key, value) => (object[key] = value) }
    mutations.SAVE_RPC.call({ _vm: vm }, state, {
      netId: 1,
      name: 'custom',
      url: 'https://private.example'
    })
    expect(state.netId1.rpc).toEqual({
      name: 'custom',
      url: 'https://private.example',
      source: 'custom'
    })
    mutations.SAVE_RPC.call({ _vm: vm }, state, {
      netId: 1,
      name: 'PublicNode',
      url: 'https://ethereum-rpc.publicnode.com'
    })
    expect(state.netId1.rpc.source).toBe('default')
  })
})
