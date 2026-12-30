import { actions as feeActions, mutations as feeMutations, state as createFeesState } from '@/store/fees'

const OLD_RELAYER = '0x' + '11'.repeat(20)
const NEW_RELAYER = '0x' + '22'.repeat(20)

function makeQuote({
  fee = '1000',
  networkFee = '21000',
  relayerAddress = OLD_RELAYER,
  refund = '0',
  defaultRefund = '0',
  currency = 'eth'
} = {}) {
  return Object.freeze({
    relayerAddress,
    currency,
    amount: 1,
    refund,
    defaultRefund,
    fee,
    networkFee
  })
}

function deferred() {
  let settleResolve
  let settleReject
  const promise = new Promise((resolve, reject) => {
    settleResolve = resolve
    settleReject = reject
  })
  return { promise, resolve: settleResolve, reject: settleReject }
}

function createFeeHarness(
  buildImpl,
  {
    rootState = { application: { isEthToReceiveCustom: false } },
    rootGetters = { 'metamask/nativeCurrency': 'eth' }
  } = {}
) {
  const state = createFeesState()
  let builder = buildImpl
  const rootCommits = []
  const commit = (type, payload) => {
    if (type.includes('/')) {
      rootCommits.push({ type, payload })
      return
    }
    feeMutations[type](state, payload)
  }
  const dispatch = jest.fn((type, payload) => {
    switch (type) {
      case 'buildWithdrawalQuote':
        return builder(payload)
      case 'requestWithdrawalQuote':
        return feeActions.requestWithdrawalQuote({ state, commit, dispatch, rootState, rootGetters }, payload)
      case 'invalidateWithdrawalQuote':
        return Promise.resolve(feeActions.invalidateWithdrawalQuote({ commit }, payload))
      case 'calculateWithdrawalFeeViaRelayer':
        return feeActions.calculateWithdrawalFeeViaRelayer({ dispatch }, payload)
      default:
        return Promise.reject(new Error(`Unexpected dispatch: ${type}`))
    }
  })

  return {
    state,
    dispatch,
    commit,
    rootState,
    rootGetters,
    rootCommits,
    setBuilder(fn) {
      builder = fn
    }
  }
}

describe('withdrawal quote lifecycle', () => {
  test('a successful request stores an immutable ready quote and its preview values', async () => {
    const quote = makeQuote({ fee: '1234', networkFee: '21000' })
    const { state, dispatch } = createFeeHarness(() => Promise.resolve(quote))

    const result = await dispatch('requestWithdrawalQuote', { tx: {} })

    expect(result).toBe(quote)
    expect(state.quoteStatus).toBe('ready')
    expect(state.withdrawalQuote).toBe(quote)
    expect(state.quoteError).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('1234')
    expect(state.withdrawalNetworkFee.toString()).toBe('21000')
  })

  test('forwards the expected note identity to the quote builder', async () => {
    const quote = makeQuote({ fee: '1234' })
    const payloads = []
    const { dispatch } = createFeeHarness((payload) => {
      payloads.push(payload)
      return Promise.resolve(quote)
    })
    const expected = { netId: 1, currency: 'dai', amount: '100' }

    await dispatch('requestWithdrawalQuote', { tx: { to: '0xpool' }, expected })

    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toEqual({ tx: { to: '0xpool' }, expected })
  })

  test('starting a new request immediately clears the previous quote before it resolves', async () => {
    const oldQuote = makeQuote({ fee: '111', networkFee: '22' })
    const pending = deferred()
    const newQuote = makeQuote({ fee: '999', networkFee: '33', relayerAddress: NEW_RELAYER })
    const { state, dispatch, setBuilder } = createFeeHarness(() => Promise.resolve(oldQuote))

    await dispatch('requestWithdrawalQuote', { tx: {} })
    expect(state.withdrawalQuote).toBe(oldQuote)

    setBuilder(() => pending.promise)
    const request = dispatch('requestWithdrawalQuote', { tx: {} })

    // The stale quote is gone synchronously, while the new one is in flight.
    expect(state.quoteStatus).toBe('quoting')
    expect(state.withdrawalQuote).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('0')
    expect(state.withdrawalNetworkFee.toString()).toBe('0')

    pending.resolve(newQuote)
    await expect(request).resolves.toBe(newQuote)
    expect(state.quoteStatus).toBe('ready')
    expect(state.withdrawalQuote).toBe(newQuote)
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('999')
    expect(state.withdrawalNetworkFee.toString()).toBe('33')
  })

  test('a failed request leaves no old quote, preview value, or usable status', async () => {
    const oldQuote = makeQuote({ fee: '555', networkFee: '44' })
    const { state, dispatch, setBuilder } = createFeeHarness(() => Promise.resolve(oldQuote))

    await dispatch('requestWithdrawalQuote', { tx: {} })
    expect(state.quoteStatus).toBe('ready')

    setBuilder(() => Promise.reject(new Error('oracle unavailable')))
    await expect(dispatch('requestWithdrawalQuote', { tx: {} })).rejects.toThrow('oracle unavailable')

    expect(state.quoteStatus).toBe('error')
    expect(state.quoteError).toBe('oracle unavailable')
    expect(state.withdrawalQuote).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('0')
    expect(state.withdrawalNetworkFee.toString()).toBe('0')
  })

  test('the fire-and-forget preview action also clears state on failure', async () => {
    const oldQuote = makeQuote({ fee: '777', networkFee: '55' })
    const { state, dispatch, setBuilder } = createFeeHarness(() => Promise.resolve(oldQuote))
    await dispatch('requestWithdrawalQuote', { tx: {} })

    setBuilder(() => Promise.reject(new Error('preview failed')))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const result = await dispatch('calculateWithdrawalFeeViaRelayer', {})
    console.error.mockRestore()

    expect(result).toBeNull()
    expect(state.quoteStatus).toBe('error')
    expect(state.quoteError).toBe('preview failed')
    expect(state.withdrawalQuote).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('0')
  })

  test('a superseded old success cannot overwrite the newer quote', async () => {
    const first = deferred()
    const second = deferred()
    let calls = 0
    const newestQuote = makeQuote({ fee: '222', relayerAddress: NEW_RELAYER })
    const { state, dispatch } = createFeeHarness(() => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    })

    const oldRequest = dispatch('requestWithdrawalQuote', { tx: {} })
    const newRequest = dispatch('requestWithdrawalQuote', { tx: {} })

    second.resolve(newestQuote)
    await expect(newRequest).resolves.toBe(newestQuote)
    expect(state.quoteStatus).toBe('ready')

    first.resolve(makeQuote({ fee: '111' }))
    await expect(oldRequest).resolves.toBeNull()
    expect(state.withdrawalQuote).toBe(newestQuote)
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('222')
  })

  test('a stale non-native quote cannot overwrite the newer refund defaults', async () => {
    const first = deferred()
    const second = deferred()
    let calls = 0
    const { state, dispatch, rootCommits } = createFeeHarness(() => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    })

    const oldRequest = dispatch('requestWithdrawalQuote', { tx: {} })
    const newRequest = dispatch('requestWithdrawalQuote', { tx: {} })

    const newestQuote = makeQuote({
      currency: 'dai',
      refund: '222',
      defaultRefund: '222',
      fee: '200',
      relayerAddress: NEW_RELAYER
    })
    second.resolve(newestQuote)
    await expect(newRequest).resolves.toBe(newestQuote)

    expect(rootCommits).toEqual([
      { type: 'application/SAVE_DEFAULT_ETH_TO_RECEIVE', payload: { ethToReceive: '222' } },
      { type: 'application/SAVE_ETH_TO_RECEIVE', payload: { ethToReceive: '222' } }
    ])

    first.resolve(makeQuote({ currency: 'dai', refund: '111', defaultRefund: '111', fee: '100' }))
    await expect(oldRequest).resolves.toBeNull()

    // Late old quote neither changes fees state nor the app-level refund values.
    expect(state.withdrawalQuote).toBe(newestQuote)
    expect(rootCommits).toEqual([
      { type: 'application/SAVE_DEFAULT_ETH_TO_RECEIVE', payload: { ethToReceive: '222' } },
      { type: 'application/SAVE_ETH_TO_RECEIVE', payload: { ethToReceive: '222' } }
    ])
  })

  test('a current non-native quote in custom-refund mode only updates the default reference', async () => {
    const customRefund = '999999'
    const defaultRefund = '12345'
    const rootState = { application: { isEthToReceiveCustom: true } }
    const quote = makeQuote({
      currency: 'dai',
      refund: customRefund,
      defaultRefund,
      fee: '500'
    })
    const { dispatch, rootCommits } = createFeeHarness(() => Promise.resolve(quote), { rootState })

    await expect(dispatch('requestWithdrawalQuote', { tx: {} })).resolves.toBe(quote)

    expect(rootCommits).toEqual([
      { type: 'application/SAVE_DEFAULT_ETH_TO_RECEIVE', payload: { ethToReceive: defaultRefund } }
    ])
  })

  test('a superseded old failure cannot clear the newer in-flight quote', async () => {
    const first = deferred()
    const second = deferred()
    let calls = 0
    const newestQuote = makeQuote({ fee: '333', relayerAddress: NEW_RELAYER })
    const { state, dispatch } = createFeeHarness(() => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    })

    const oldRequest = dispatch('requestWithdrawalQuote', { tx: {} })
    const newRequest = dispatch('requestWithdrawalQuote', { tx: {} })

    first.reject(new Error('old oracle error'))
    await expect(oldRequest).rejects.toThrow('old oracle error')
    expect(state.quoteStatus).toBe('quoting')
    expect(state.quoteError).toBeNull()

    second.resolve(newestQuote)
    await expect(newRequest).resolves.toBe(newestQuote)
    expect(state.quoteStatus).toBe('ready')
    expect(state.withdrawalQuote).toBe(newestQuote)
  })

  test('invalidation clears the current quote and ignores a late response', async () => {
    const oldQuote = makeQuote({ fee: '444' })
    const pending = deferred()
    const { state, dispatch, commit, setBuilder } = createFeeHarness(() => Promise.resolve(oldQuote))

    await dispatch('requestWithdrawalQuote', { tx: {} })
    const generationBefore = state.quoteGeneration
    setBuilder(() => pending.promise)
    const lateRequest = dispatch('requestWithdrawalQuote', { tx: {} })

    feeActions.invalidateWithdrawalQuote({ commit })
    expect(state.quoteGeneration).toBe(generationBefore + 2)
    expect(state.quoteStatus).toBe('idle')
    expect(state.withdrawalQuote).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('0')

    pending.resolve(makeQuote({ fee: '555' }))
    await expect(lateRequest).resolves.toBeNull()
    expect(state.quoteStatus).toBe('idle')
    expect(state.withdrawalQuote).toBeNull()
    expect(state.withdrawalFeeViaRelayer.toString()).toBe('0')
  })
})

describe('changing quote inputs', () => {
  function createContext() {
    const rootState = {
      relayer: {
        selectedRelayer: {
          address: OLD_RELAYER,
          tornadoServiceFee: 0.36
        }
      },
      application: {
        selectedStatistic: { currency: 'eth', amount: 1 },
        ethToReceive: '0',
        isEthToReceiveCustom: false
      },
      price: {
        prices: { eth: '1' }
      }
    }
    const oracle = {
      getGas: jest.fn(() => Promise.resolve('0x5208')),
      calculateRefundInETH: jest.fn(() => Promise.resolve('777777')),
      calculateWithdrawalFeeViaRelayer: jest.fn((...args) =>
        Promise.resolve(args[2] === 0.36 ? '3600' : '3800')
      )
    }
    return {
      rootState,
      oracle,
      context: {
        dispatch: jest.fn(() => Promise.resolve(undefined)),
        getters: { oracle },
        rootGetters: {
          'metamask/nativeCurrency': 'eth',
          'metamask/netId': 1,
          'metamask/networkConfig': {
            tokens: { eth: { decimals: 18 }, dai: { decimals: 18 } }
          }
        },
        rootState
      }
    }
  }

  test('the next quote uses the newly selected relayer and fee, not the previous relayer', async () => {
    const { rootState, context } = createContext()
    const harness = createFeeHarness((payload) => feeActions.buildWithdrawalQuote(context, payload))

    const first = await harness.dispatch('requestWithdrawalQuote', { tx: {} })
    expect(first.relayerAddress).toBe(OLD_RELAYER)
    expect(first.fee).toBe('3600')

    // RelayerTab.onSave commits the new relayer first, then invalidates and refreshes.
    rootState.relayer.selectedRelayer = {
      address: NEW_RELAYER,
      tornadoServiceFee: 0.38
    }
    await harness.dispatch('invalidateWithdrawalQuote')
    expect(harness.state.withdrawalQuote).toBeNull()
    expect(harness.state.withdrawalFeeViaRelayer.toString()).toBe('0')

    const second = await harness.dispatch('calculateWithdrawalFeeViaRelayer', {})
    expect(second.relayerAddress).toBe(NEW_RELAYER)
    expect(second.fee).toBe('3800')
    expect(harness.state.withdrawalQuote).toBe(second)
    expect(harness.state.withdrawalFeeViaRelayer.toString()).toBe('3800')
  })

  test('a changed custom ETH purchase is passed into the fresh fee quote', async () => {
    const { rootState, context, oracle } = createContext()
    rootState.application.selectedStatistic = { currency: 'dai', amount: 1000 }
    rootState.application.ethToReceive = '123456789'
    rootState.application.isEthToReceiveCustom = true
    rootState.price.prices.dai = '0.0006'

    const quote = await feeActions.buildWithdrawalQuote(context, { tx: {} })

    expect(quote.currency).toBe('dai')
    expect(quote.refund).toBe('123456789')
    expect(quote.defaultRefund).toBe('777777')
    expect(oracle.calculateWithdrawalFeeViaRelayer).toHaveBeenCalledWith(
      'user_withdrawal',
      {},
      0.36,
      'dai',
      1000,
      18,
      '123456789',
      '0.0006'
    )
  })
})
