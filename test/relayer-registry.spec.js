const namehash = require('eth-ens-namehash')

jest.mock('@/services', () => ({
  graph: { getAllRegisters: jest.fn() }
}))

const MULTICALL3_ADDRESS = '0xcA11bde05977b3631167028862bE2a173976CA11'

function makeRelayers(count, prefix = 'relayer') {
  return Array.from({ length: count }, (_, i) => ({
    ensName: `${prefix}${i}.eth`,
    relayerAddress: '0x' + (i + 1).toString(16).padStart(40, '0')
  }))
}

describe('RelayerRegister.getValidRelayers', () => {
  let relayerRegisterService
  let aggregate3Call
  let ownerByCallData
  let provider
  let warnSpy
  let errorSpy

  const makeService = (relayers) => {
    ownerByCallData = new Map(
      relayers.map((relayer) => [namehash.hash(relayer.ensName), relayer.relayerAddress])
    )
    return relayerRegisterService(provider)
  }

  beforeEach(() => {
    jest.resetModules()
    aggregate3Call = jest.fn((calls) =>
      Promise.resolve(calls.map(() => ({ success: true, returnData: '0xok' })))
    )
    ownerByCallData = new Map()

    function FakeContract(abi, address) {
      if (address === MULTICALL3_ADDRESS) {
        return {
          methods: {
            aggregate3: (calls) => ({
              call: (options) =>
                aggregate3Call(calls, options).then((results) =>
                  results.map((result, index) => {
                    if (!result.success || !result.returnData || result.returnData === '0x') {
                      return result
                    }
                    const owner = ownerByCallData.get(calls[index].callData)
                    return { ...result, returnData: '0x' + owner.slice(2) }
                  })
                )
            })
          }
        }
      }
      return {
        methods: {
          relayersData: (hashes) => ({
            encodeABI: () => hashes[0]
          })
        }
      }
    }

    provider = {
      eth: {
        Contract: FakeContract,
        abi: {
          decodeParameters: (outputs, returnData) => [
            [
              {
                owner: '0x' + returnData.slice(2),
                balance: '1000000000000000000000',
                isRegistered: true,
                records: new Array(20).fill('relay.example')
              }
            ]
          ]
        }
      }
    }

    window.$nuxt = { $indexedDB: () => ({ isBlocked: false }) }
    relayerRegisterService = require('../services/registry').relayerRegisterService
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    errorSpy.mockRestore()
  })

  test('uses RPC-safe initial chunks to validate every relayer', async () => {
    const relayers = makeRelayers(45)
    const service = makeService(relayers)

    const result = await service.getValidRelayers(relayers, 'mainnet-tornado')

    expect(result).toHaveLength(45)
    expect(aggregate3Call.mock.calls.map(([calls]) => calls.length)).toEqual([20, 20, 5])
  })

  test('splits an oversized Multicall3 batch instead of dropping its relayers', async () => {
    const relayers = makeRelayers(45)
    aggregate3Call.mockImplementation((calls) => {
      if (calls.length > 8) {
        return Promise.reject(new Error('request exceeds the allowed range or size; narrow the request'))
      }
      return Promise.resolve(calls.map(() => ({ success: true, returnData: '0xok' })))
    })
    const service = makeService(relayers)

    const result = await service.getValidRelayers(relayers, 'mainnet-tornado')

    expect(result).toHaveLength(45)
    expect(aggregate3Call).toHaveBeenCalledWith(expect.any(Array), { gas: 10000000 })
    expect(aggregate3Call.mock.calls.some(([calls]) => calls.length === 20)).toBe(true)
    expect(aggregate3Call.mock.calls.some(([calls]) => calls.length === 10)).toBe(true)
    expect(aggregate3Call.mock.calls.some(([calls]) => calls.length === 5)).toBe(true)
  })

  test('does not cache an incomplete result and the next call recovers all relayers', async () => {
    const relayers = makeRelayers(25)
    const failedAddress = relayers[24].relayerAddress
    let rpcUnavailable = true
    aggregate3Call.mockImplementation((calls) => {
      const touchesUnavailableRelayer = calls.some(
        (call) => ownerByCallData.get(call.callData) === failedAddress
      )
      if (rpcUnavailable && touchesUnavailableRelayer) {
        return Promise.reject(new Error('RPC unavailable'))
      }
      return Promise.resolve(calls.map(() => ({ success: true, returnData: '0xok' })))
    })
    const service = makeService(relayers)

    const partial = await service.getValidRelayers(relayers, 'mainnet-tornado')
    // Only the unavailable relayer is missing; its healthy neighbours survive
    // because the failed aggregate batch is split down to individual calls.
    expect(partial).toHaveLength(24)
    expect(partial.map((item) => item.ensName)).not.toContain('relayer24.eth')

    rpcUnavailable = false
    const callsBeforeRetry = aggregate3Call.mock.calls.length
    const complete = await service.getValidRelayers(relayers, 'mainnet-tornado')

    expect(complete).toHaveLength(25)
    expect(aggregate3Call.mock.calls.length).toBeGreaterThan(callsBeforeRetry)
  })

  test.each([
    ['first', 0],
    ['middle', 5]
  ])('a poison relayer at the %s position never hides healthy siblings', async (_position, poisonIndex) => {
    const relayers = makeRelayers(25)
    const poisonAddress = relayers[poisonIndex].relayerAddress
    aggregate3Call.mockImplementation((calls) => {
      const touchesPoison = calls.some((call) => ownerByCallData.get(call.callData) === poisonAddress)
      if (touchesPoison) return Promise.reject(new Error('one entry makes this aggregate estimate revert'))
      return Promise.resolve(calls.map(() => ({ success: true, returnData: '0xok' })))
    })
    const service = makeService(relayers)

    const result = await service.getValidRelayers(relayers, 'mainnet-tornado')

    expect(result).toHaveLength(24)
    expect(result.map((item) => item.ensName)).not.toContain(`relayer${poisonIndex}.eth`)
    expect(result.map((item) => item.ensName)).toContain('relayer24.eth')
  })

  test.each([
    '429 Too Many Requests',
    'request timed out',
    'connection not open on send()',
    'HTTP 503 Service Unavailable',
    'NetworkError: Failed to fetch'
  ])('does not recursively split a node-wide transport failure: %s', async (message) => {
    const relayers = makeRelayers(45)
    aggregate3Call.mockRejectedValue(new Error(message))
    const service = makeService(relayers)

    const result = await service.getValidRelayers(relayers, 'mainnet-tornado')

    expect(result).toEqual([])
    expect(aggregate3Call).toHaveBeenCalledTimes(1)
  })

  test('cache identity is the relayer list, not merely its length', async () => {
    const firstList = makeRelayers(3, 'alpha')
    const secondList = makeRelayers(3, 'beta')
    const firstResult = await makeService(firstList).getValidRelayers(firstList, 'mainnet-tornado')

    const cachedResult = await makeService(firstList).getValidRelayers(firstList, 'mainnet-tornado')
    expect(cachedResult).toEqual(firstResult)
    expect(aggregate3Call).toHaveBeenCalledTimes(1)

    const secondResult = await makeService(secondList).getValidRelayers(secondList, 'mainnet-tornado')
    expect(aggregate3Call).toHaveBeenCalledTimes(2)
    expect(secondResult.map((item) => item.ensName)).toEqual(secondList.map((item) => item.ensName))
  })

  test('deduplicates concurrent validation requests for the same relayer list', async () => {
    const relayers = makeRelayers(3)
    let resolveRpc
    aggregate3Call.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve
        })
    )
    const service = makeService(relayers)

    const first = service.getValidRelayers(relayers, 'mainnet-tornado')
    const second = service.getValidRelayers(relayers, 'mainnet-tornado')
    expect(aggregate3Call).toHaveBeenCalledTimes(1)

    const calls = aggregate3Call.mock.calls[0][0]
    resolveRpc(calls.map(() => ({ success: true, returnData: '0xok' })))
    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(firstResult).toHaveLength(3)
    expect(secondResult).toHaveLength(3)
    expect(aggregate3Call).toHaveBeenCalledTimes(1)
  })
})
