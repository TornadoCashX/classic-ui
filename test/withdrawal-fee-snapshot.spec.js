import applicationModule from '@/store/application'
import { actions as feeActions, mutations as feeMutations, state as createFeesState } from '@/store/fees'

const mockFixedWidthHex = (value, length = 32) =>
  '0x' +
  BigInt(value)
    .toString(16)
    .padStart(length * 2, '0')

const mockWitnessInputs = []

jest.mock('@/services', () => ({
  graph: {},
  treesInterface: {},
  EventsFactory: jest.fn()
}))

jest.mock('@/utils', () => ({
  randomBN: jest.fn(),
  parseNote: jest.fn(),
  toFixedHex: (value, length) => mockFixedWidthHex(value, length),
  saveAsFile: jest.fn(),
  isEmptyArray: (value) => !Array.isArray(value) || !value.length,
  parseHexNote: jest.fn(),
  checkCommitments: jest.fn(),
  buffPedersenHash: jest.fn()
}))

jest.mock('../store/snark', () => ({
  buildGroth16: jest.fn(() => Promise.resolve({})),
  getTornadoKeys: jest.fn(() => Promise.resolve({ circuit: {}, provingKey: {} })),
  download: jest.fn()
}))

jest.mock('@tornado/websnark/src/utils', () => ({
  genWitnessAndProve: jest.fn((groth16, input) => {
    mockWitnessInputs.push(input)
    return Promise.resolve({})
  }),
  toSolidityInput: jest.fn(() => ({ proof: '0xproof' }))
}))

const applicationActions = applicationModule.actions

const NEW_RELAYER = '0x' + '22'.repeat(20)
const RELAYER_URL = 'https://relayer.example/'
const RECIPIENT = BigInt('0x' + '33'.repeat(20))
const STALE_CACHED_FEE = '999999999999999999999999'
const FRESH_FEE = '123456789012345678'

function createContext({ netId = 1, providedQuote } = {}) {
  const fees = createFeesState()
  fees.withdrawalFeeViaRelayer = STALE_CACHED_FEE

  const freshQuote = Object.freeze({
    relayerAddress: NEW_RELAYER,
    relayerUrl: RELAYER_URL,
    netId,
    currency: 'eth',
    amount: 1,
    fee: FRESH_FEE,
    refund: '0'
  })

  const dispatch = jest.fn((type) => {
    if (type === 'fees/requestWithdrawalQuote') return Promise.resolve(freshQuote)
    return Promise.reject(new Error(`Unexpected dispatch: ${type}`))
  })

  return {
    freshQuote,
    dispatch,
    context: {
      rootGetters: {
        'metamask/nativeCurrency': 'eth'
      },
      rootState: {
        relayer: {
          selectedRelayer: {
            address: NEW_RELAYER,
            url: RELAYER_URL,
            tornadoServiceFee: 0.38
          }
        },
        fees,
        application: {
          // Deliberately stale/native-irrelevant state: proof must only use quote.refund.
          ethToReceive: '999999999999'
        }
      },
      state: {
        withdrawType: 'relayer',
        ethToReceive: '999999999999'
      },
      getters: {
        relayerWithdrawalTxData: jest.fn(() => ({}))
      },
      dispatch
    },
    args: {
      root: BigInt(123),
      note: {
        netId,
        currency: 'eth',
        amount: 1,
        nullifierHash: BigInt(456),
        secret: BigInt(789),
        nullifier: BigInt(1011)
      },
      tree: {
        path: jest.fn(() => ({
          pathElements: [BigInt(1)],
          pathIndices: [0]
        }))
      },
      recipient: RECIPIENT,
      leafIndex: 0,
      quote: providedQuote
    }
  }
}

beforeEach(() => {
  mockWitnessInputs.length = 0
})

describe('proof fee snapshot isolation', () => {
  test('mainnet proof uses the freshly returned quote, not stale Vuex fee', async () => {
    const { context, args, dispatch, freshQuote } = createContext()

    const result = await applicationActions.createSnarkProof(context, args)

    expect(mockWitnessInputs).toHaveLength(1)
    expect(mockWitnessInputs[0].fee).toBe(BigInt(freshQuote.fee))
    expect(mockWitnessInputs[0].fee).not.toBe(BigInt(STALE_CACHED_FEE))
    expect(mockWitnessInputs[0].relayer).toBe(BigInt(NEW_RELAYER))
    expect(mockWitnessInputs[0].refund).toBe(BigInt(0))
    expect(result.args[4]).toBe(mockFixedWidthHex(freshQuote.fee))
    expect(result.args[5]).toBe(mockFixedWidthHex(0))
    expect(result.binding).toEqual({
      netId: 1,
      currency: 'eth',
      amount: '1',
      relayerAddress: NEW_RELAYER,
      relayerUrl: RELAYER_URL,
      fee: FRESH_FEE,
      refund: '0'
    })
    expect(dispatch).toHaveBeenCalledWith(
      'fees/requestWithdrawalQuote',
      { tx: {}, expected: { netId: 1, currency: 'eth', amount: 1 } },
      { root: true }
    )
    expect(dispatch).not.toHaveBeenCalledWith(
      'fees/calculateWithdrawalFeeViaRelayer',
      expect.anything(),
      expect.anything()
    )
  })

  test('an explicitly supplied final quote is used verbatim even if Vuex cache differs', async () => {
    const suppliedQuote = Object.freeze({
      relayerAddress: NEW_RELAYER,
      relayerUrl: RELAYER_URL,
      netId: 1,
      currency: 'eth',
      amount: 1,
      fee: '777777777',
      refund: '123456'
    })
    const { context, args, dispatch } = createContext({ providedQuote: suppliedQuote })

    const result = await applicationActions.createSnarkProof(context, args)

    expect(mockWitnessInputs).toHaveLength(1)
    expect(mockWitnessInputs[0].fee).toBe(BigInt(suppliedQuote.fee))
    expect(mockWitnessInputs[0].fee).not.toBe(BigInt(STALE_CACHED_FEE))
    expect(mockWitnessInputs[0].refund).toBe(BigInt(suppliedQuote.refund))
    expect(result.args[4]).toBe(mockFixedWidthHex(suppliedQuote.fee))
    expect(result.args[5]).toBe(mockFixedWidthHex(suppliedQuote.refund))
    expect(dispatch).not.toHaveBeenCalledWith(
      'fees/requestWithdrawalQuote',
      expect.anything(),
      expect.anything()
    )
  })

  test.each([
    ['currency', { currency: 'usdc' }],
    ['amount', { amount: '10' }],
    ['network', { netId: 56 }]
  ])(
    'rejects a supplied quote for a different note %s without generating a witness',
    async (_label, changed) => {
      const suppliedQuote = Object.freeze({
        relayerAddress: NEW_RELAYER,
        relayerUrl: RELAYER_URL,
        netId: 1,
        currency: 'eth',
        amount: 1,
        fee: '777',
        refund: '0',
        ...changed
      })
      const { context, args } = createContext({ providedQuote: suppliedQuote })
      await expect(applicationActions.createSnarkProof(context, args)).rejects.toThrow(
        'Withdrawal quote does not match this note'
      )
      expect(mockWitnessInputs).toHaveLength(0)
    }
  )

  test('rejects proof generation if the selected relayer endpoint changes before the proof is bound', async () => {
    const suppliedQuote = Object.freeze({
      relayerAddress: NEW_RELAYER,
      relayerUrl: RELAYER_URL,
      netId: 1,
      currency: 'eth',
      amount: 1,
      fee: '777',
      refund: '0'
    })
    const { context, args } = createContext({ providedQuote: suppliedQuote })
    context.rootState.relayer.selectedRelayer.url = 'https://different-relayer.example/'
    await expect(applicationActions.createSnarkProof(context, args)).rejects.toThrow(
      'Selected relayer changed while generating the proof'
    )
    expect(mockWitnessInputs).toHaveLength(0)
  })

  test('changing the relayer removes cached proofs so they cannot be sent to the new endpoint', () => {
    const state = {
      notes: {
        relayerProof: { proof: '0xa', binding: { relayerAddress: NEW_RELAYER } },
        walletProof: { proof: '0xb', args: [] }
      }
    }
    const vm = { $delete: (object, key) => delete object[key] }
    applicationModule.mutations.INVALIDATE_RELAYER_PROOFS.call({ _vm: vm }, state)
    expect(state.notes).toEqual({ walletProof: { proof: '0xb', args: [] } })
  })

  test.each([
    ['sidechain', 10],
    ['bsc', 56],
    ['polygon', 137]
  ])(
    '%s final proof uses returned quote while the dummy proof only uses a placeholder',
    async (name, netId) => {
      const { context, args, freshQuote } = createContext({ netId })

      const result = await applicationActions.createSnarkProof(context, args)

      expect(mockWitnessInputs).toHaveLength(2)
      expect(mockWitnessInputs[0].fee).toBe(BigInt(0)) // temporary proof for calldata encoding only
      expect(mockWitnessInputs[0].refund).toBe(BigInt(0))
      expect(mockWitnessInputs[1].fee).toBe(BigInt(freshQuote.fee))
      expect(mockWitnessInputs[1].fee).not.toBe(BigInt(STALE_CACHED_FEE))
      expect(mockWitnessInputs[1].refund).toBe(BigInt(freshQuote.refund))
      expect(result.args[4]).toBe(mockFixedWidthHex(freshQuote.fee))
    }
  )
})

describe('mainnet ERC-20 fee and refund binding', () => {
  const DEFAULT_REFUND = '25000000000000'
  const TOKEN_FEE = '500000000000000000000'
  const TOKENS = [
    ['dai', 18],
    ['usdc', 6],
    ['usdt', 6],
    ['wbtc', 8],
    ['cdai', 8]
  ]

  function createErc20QuoteContext(token, decimals, { customRefund } = {}) {
    const isCustom = typeof customRefund !== 'undefined'
    const rootState = {
      relayer: {
        selectedRelayer: {
          address: NEW_RELAYER,
          url: RELAYER_URL,
          tornadoServiceFee: 0.38
        }
      },
      application: {
        selectedStatistic: { currency: token, amount: 1000 },
        ethToReceive: isCustom ? customRefund : DEFAULT_REFUND,
        isEthToReceiveCustom: isCustom
      },
      price: {
        prices: { [token]: '0.0006' }
      }
    }
    const oracle = {
      getGas: jest.fn(() => Promise.resolve('0x5208')),
      calculateRefundInETH: jest.fn(() => Promise.resolve(DEFAULT_REFUND)),
      calculateWithdrawalFeeViaRelayer: jest.fn(() => Promise.resolve(TOKEN_FEE))
    }
    const context = {
      dispatch: jest.fn((type) => {
        if (type === 'application/setDefaultEthToReceive') {
          if (!rootState.application.isEthToReceiveCustom) {
            rootState.application.ethToReceive = DEFAULT_REFUND
          }
          return Promise.resolve(undefined)
        }
        return Promise.reject(new Error(`Unexpected dispatch: ${type}`))
      }),
      getters: { oracle },
      rootGetters: {
        'metamask/nativeCurrency': 'eth',
        'metamask/netId': 1,
        'metamask/networkConfig': {
          tokens: {
            eth: { decimals: 18 },
            [token]: { decimals }
          }
        }
      },
      rootState
    }
    return { context, oracle, rootState }
  }

  test.each(TOKENS)(
    'mainnet %s: the refund charged in fee is exactly the proof refund',
    async (token, decimals) => {
      const { context, oracle } = createErc20QuoteContext(token, decimals)

      const quote = await feeActions.buildWithdrawalQuote(context, { tx: {} })

      expect(quote.currency).toBe(token)
      expect(quote.refund).toBe(DEFAULT_REFUND)
      expect(quote.defaultRefund).toBe(DEFAULT_REFUND)
      expect(quote.fee).toBe(TOKEN_FEE)
      expect(oracle.calculateWithdrawalFeeViaRelayer).toHaveBeenCalledWith(
        'user_withdrawal',
        {},
        0.38,
        token,
        1000,
        decimals,
        DEFAULT_REFUND,
        '0.0006'
      )

      const { context: proofContext, args } = createContext({ providedQuote: quote })
      args.note.currency = token
      args.note.amount = 1000
      const result = await applicationActions.createSnarkProof(proofContext, args)

      expect(mockWitnessInputs).toHaveLength(1)
      expect(mockWitnessInputs[0].fee).toBe(BigInt(quote.fee))
      expect(mockWitnessInputs[0].refund).toBe(BigInt(DEFAULT_REFUND))
      expect(mockWitnessInputs[0].refund).not.toBe(BigInt(0))
      expect(mockWitnessInputs[0].relayer).toBe(BigInt(NEW_RELAYER))
      expect(result.args[4]).toBe(mockFixedWidthHex(quote.fee))
      expect(result.args[5]).toBe(mockFixedWidthHex(DEFAULT_REFUND))
    }
  )

  test('a custom ETH purchase is charged in fee and written into the proof unchanged', async () => {
    const customRefund = '987654321000000'
    const { context, oracle } = createErc20QuoteContext('dai', 18, { customRefund })

    const quote = await feeActions.buildWithdrawalQuote(context, { tx: {} })

    expect(quote.refund).toBe(customRefund)
    expect(quote.defaultRefund).toBe(DEFAULT_REFUND)
    expect(oracle.calculateWithdrawalFeeViaRelayer).toHaveBeenCalledWith(
      'user_withdrawal',
      {},
      0.38,
      'dai',
      1000,
      18,
      customRefund,
      '0.0006'
    )

    const { context: proofContext, args } = createContext({ providedQuote: quote })
    args.note.currency = 'dai'
    args.note.amount = 1000
    const result = await applicationActions.createSnarkProof(proofContext, args)

    expect(mockWitnessInputs[0].fee).toBe(BigInt(TOKEN_FEE))
    expect(mockWitnessInputs[0].refund).toBe(BigInt(customRefund))
    expect(result.args[5]).toBe(mockFixedWidthHex(customRefund))
  })

  test('fee and refund are captured atomically even if state changes while the oracle is resolving', async () => {
    const { context, rootState } = createErc20QuoteContext('usdc', 6)
    let resolveFee
    let notifyOracleCalled
    const oracleCalled = new Promise((resolve) => {
      notifyOracleCalled = resolve
    })
    context.getters.oracle.calculateWithdrawalFeeViaRelayer = jest.fn((...args) => {
      const [, , , , , , refundArgument] = args
      expect(refundArgument).toBe(DEFAULT_REFUND)
      // Simulate another action mutating the store before this oracle resolves.
      rootState.application.ethToReceive = '1111111111111111'
      notifyOracleCalled()
      return new Promise((resolve) => {
        resolveFee = () => resolve('123000000')
      })
    })

    const pendingQuote = feeActions.buildWithdrawalQuote(context, { tx: {} })
    await oracleCalled
    resolveFee()
    const quote = await pendingQuote

    expect(quote.refund).toBe(DEFAULT_REFUND)
    expect(quote.fee).toBe('123000000')
  })

  test('a quote missing refund is rejected and no proof is generated', async () => {
    const incompleteQuote = { relayerAddress: NEW_RELAYER, fee: FRESH_FEE }
    const { context, args } = createContext({ providedQuote: incompleteQuote })

    await expect(applicationActions.createSnarkProof(context, args)).rejects.toThrow(
      'Missing final withdrawal quote'
    )
    expect(mockWitnessInputs).toHaveLength(0)
  })
})

describe('fees quote construction', () => {
  const ORACLE_FEE = '424242424242424242'

  function createQuoteContext() {
    const rootState = {
      relayer: {
        selectedRelayer: {
          address: NEW_RELAYER,
          url: RELAYER_URL,
          tornadoServiceFee: 0.38
        }
      },
      application: {
        selectedStatistic: { currency: 'eth', amount: 1 },
        ethToReceive: '0'
      },
      price: {
        prices: { eth: '1' }
      }
    }
    const oracle = {
      getGas: jest.fn(() => Promise.resolve('0x5208')),
      calculateWithdrawalFeeViaRelayer: jest.fn(() => Promise.resolve(ORACLE_FEE))
    }

    return {
      oracle,
      context: {
        dispatch: jest.fn(() => Promise.resolve(undefined)),
        commit: jest.fn(),
        getters: { oracle },
        rootGetters: {
          'metamask/nativeCurrency': 'eth',
          'metamask/netId': 1,
          'metamask/networkConfig': {
            tokens: { eth: { decimals: 18 } }
          }
        },
        rootState
      }
    }
  }

  test('buildWithdrawalQuote returns an immutable snapshot from the oracle result', async () => {
    const { context, oracle } = createQuoteContext()
    const fees = createFeesState()
    const staleCache = fees.withdrawalFeeViaRelayer

    const quote = await feeActions.buildWithdrawalQuote(context, { tx: {} })

    expect(Object.isFrozen(quote)).toBe(true)
    expect(quote.fee).toBe(ORACLE_FEE)
    expect(quote.relayerAddress).toBe(NEW_RELAYER)
    expect(quote.networkFee).toBe('21000')
    expect(quote.refund).toBe('0')
    expect(staleCache.toString()).toBe('0')
    expect(oracle.getGas).toHaveBeenCalledWith({}, 'user_withdrawal')
    expect(oracle.calculateWithdrawalFeeViaRelayer).toHaveBeenCalledWith(
      'user_withdrawal',
      {},
      0.38,
      'eth',
      1,
      18,
      '0',
      '1'
    )
  })

  test('rejects an expected-note mismatch before calling the gas or fee oracle', async () => {
    const { context, oracle } = createQuoteContext()
    await expect(
      feeActions.buildWithdrawalQuote(context, {
        tx: {},
        expected: { netId: 1, currency: 'dai', amount: 100 }
      })
    ).rejects.toThrow('Selected withdrawal changed')
    expect(oracle.getGas).not.toHaveBeenCalled()
    expect(oracle.calculateWithdrawalFeeViaRelayer).not.toHaveBeenCalled()
  })

  test('preview action updates display cache but still returns the fresh quote', async () => {
    const quote = Object.freeze({
      relayerAddress: NEW_RELAYER,
      currency: 'eth',
      amount: 1,
      fee: ORACLE_FEE,
      networkFee: '21000'
    })
    const fees = createFeesState()
    const commit = jest.fn((type, payload) => feeMutations[type](fees, payload))
    const dispatch = jest.fn((type, payload) => {
      if (type === 'requestWithdrawalQuote') {
        return feeActions.requestWithdrawalQuote(
          {
            state: fees,
            commit,
            dispatch,
            rootState: { application: { isEthToReceiveCustom: false } },
            rootGetters: { 'metamask/nativeCurrency': 'eth' }
          },
          payload
        )
      }
      if (type === 'buildWithdrawalQuote') return Promise.resolve(quote)
      return Promise.reject(new Error(`Unexpected dispatch: ${type}`))
    })

    const result = await feeActions.calculateWithdrawalFeeViaRelayer({ dispatch }, { tx: {} })

    expect(result).toBe(quote)
    expect(fees.quoteStatus).toBe('ready')
    expect(fees.withdrawalQuote).toBe(quote)
    expect(fees.withdrawalFeeViaRelayer.toString()).toBe(ORACLE_FEE)
    expect(fees.withdrawalNetworkFee.toString()).toBe('21000')
  })
})

describe('ETH purchase preference', () => {
  function runSetDefault(isEthToReceiveCustom) {
    const commit = jest.fn()
    const oracle = {
      calculateRefundInETH: jest.fn(() => Promise.resolve('777777'))
    }
    return applicationActions
      .setDefaultEthToReceive(
        {
          commit,
          state: { isEthToReceiveCustom },
          rootGetters: { 'fees/oracle': oracle }
        },
        { currency: 'dai' }
      )
      .then(() => ({ commit, oracle }))
  }

  test('default mode updates both the default and effective refund', async () => {
    const { commit } = await runSetDefault(false)

    expect(commit).toHaveBeenCalledWith('SAVE_DEFAULT_ETH_TO_RECEIVE', { ethToReceive: '777777' })
    expect(commit).toHaveBeenCalledWith('SAVE_ETH_TO_RECEIVE', { ethToReceive: '777777' })
  })

  test('custom mode updates only the default and preserves the user refund', async () => {
    const { commit } = await runSetDefault(true)

    expect(commit).toHaveBeenCalledWith('SAVE_DEFAULT_ETH_TO_RECEIVE', { ethToReceive: '777777' })
    expect(commit).not.toHaveBeenCalledWith('SAVE_ETH_TO_RECEIVE', expect.anything())
  })
})

describe('network-switch withdrawal selection', () => {
  test('restores the retained note currency and amount on its own network', () => {
    const commit = jest.fn()
    applicationActions.setNativeCurrency(
      { commit, state: { withdrawNote: 'tornado-dai-100-1-deadbeef' } },
      { netId: 1 }
    )
    expect(commit).toHaveBeenCalledWith('SET_SELECTED_INSTANCE', { currency: 'dai', amount: 100 })
    expect(commit).toHaveBeenCalledWith('SET_SELECTED_STATISTIC', { currency: 'dai', amount: 100 })
  })

  test('falls back to the native default when no note belongs to the target network', () => {
    const commit = jest.fn()
    applicationActions.setNativeCurrency(
      { commit, state: { withdrawNote: 'tornado-dai-100-56-deadbeef' } },
      { netId: 1 }
    )
    expect(commit).toHaveBeenCalledWith('SET_SELECTED_STATISTIC', { currency: 'eth', amount: 0.1 })
  })

  test('does not treat inherited object properties as configured note tokens', () => {
    const commit = jest.fn()
    expect(() =>
      applicationActions.setNativeCurrency(
        { commit, state: { withdrawNote: 'tornado-constructor-0.1-1-deadbeef' } },
        { netId: 1 }
      )
    ).not.toThrow()
    expect(commit).toHaveBeenCalledWith('SET_SELECTED_STATISTIC', { currency: 'eth', amount: 0.1 })
  })
})
