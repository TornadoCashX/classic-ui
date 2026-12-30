/* eslint-disable require-await */
import { checkMainnetRpcHealth, rankRpcCandidates, rpcRequest } from '@/utils/rpcHealth'

const NOW = 1800000000000
const FRESH_TIMESTAMP = NOW / 1000 - 12
const BLOCK_NUMBER = '0x1981234'

function rpcResponse(method, id) {
  const results = {
    eth_chainId: '0x1',
    eth_getBlockByNumber: {
      number: BLOCK_NUMBER,
      timestamp: `0x${FRESH_TIMESTAMP.toString(16)}`,
      baseFeePerGas: '0x3b9aca00'
    },
    eth_call: '0x1',
    eth_feeHistory: {
      baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
      gasUsedRatio: [0.5],
      reward: [['0x2faf080']]
    },
    eth_maxPriorityFeePerGas: '0x2faf080',
    eth_gasPrice: '0x3e95ba80'
  }
  const result = typeof results[method] === 'function' ? results[method]() : results[method]
  return { id, jsonrpc: '2.0', result }
}

function healthyFetch(overrides = {}) {
  return jest.fn(async (_url, options) => {
    const request = JSON.parse(options.body)
    const override = overrides[request.method]
    if (override instanceof Error) throw override
    if (override && override.httpStatus) {
      return { ok: false, status: override.httpStatus, json: async () => ({}) }
    }
    if (override && override.rpcError) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: 'Method not found' }
        })
      }
    }
    if (override && override.invalidJson) {
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad json')
        }
      }
    }
    if (override && override.result !== undefined) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: '2.0', id: override.id || request.id, result: override.result })
      }
    }
    return { ok: true, status: 200, json: async () => rpcResponse(request.method, request.id) }
  })
}

function check(fetchImpl, overrides = {}) {
  return checkMainnetRpcHealth('https://rpc.example.test', {
    id: 'mainnet-test',
    now: () => NOW,
    fetchImpl,
    ...overrides
  })
}

describe('mainnet startup RPC health', () => {
  test('healthy candidate reports measured capabilities and leaves unmeasured ones null', async () => {
    const fetchImpl = healthyFetch()
    const health = await check(fetchImpl)

    expect(health).toMatchObject({
      id: 'mainnet-test',
      url: 'https://rpc.example.test',
      isValid: true,
      quality: 'healthy',
      blockNumber: parseInt(BLOCK_NUMBER, 16),
      blockTimestamp: FRESH_TIMESTAMP,
      lastCheckedAt: NOW,
      error: null
    })
    expect(health.capabilities).toMatchObject({
      call: { ok: true, checkedAt: NOW },
      feeHistory: { ok: true, checkedAt: NOW },
      maxPriority: { ok: true, checkedAt: NOW },
      gasPrice: { ok: true, checkedAt: NOW },
      getLogs: { ok: null, checkedAt: null, maxRange: null },
      archiveState: { ok: null, checkedAt: null }
    })
    const methods = fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).method)
    expect(methods).toEqual(
      expect.arrayContaining([
        'eth_chainId',
        'eth_getBlockByNumber',
        'eth_call',
        'eth_feeHistory',
        'eth_maxPriorityFeePerGas',
        'eth_gasPrice'
      ])
    )
    expect(methods).not.toContain('eth_getLogs')
  })

  test('rejects a different chain', async () => {
    const health = await check(healthyFetch({ eth_chainId: { result: '0x38' } }))
    expect(health.isValid).toBe(false)
    expect(health.quality).toBe('invalid')
    expect(health.error).toBe('wrong-chain')
  })

  test('rejects a stale latest block', async () => {
    const oldTimestamp = NOW / 1000 - 181
    const health = await check(
      healthyFetch({
        eth_getBlockByNumber: {
          result: { number: BLOCK_NUMBER, timestamp: `0x${oldTimestamp.toString(16)}`, baseFeePerGas: '0x1' }
        }
      })
    )
    expect(health.isValid).toBe(false)
    expect(health.error).toBe('stale-block')
  })

  test('uses the RPC HTTP Date header for freshness when the local device clock is skewed', async () => {
    const baseFetch = healthyFetch()
    const fetchImpl = async (url, options) => {
      const response = await baseFetch(url, options)
      return {
        ...response,
        headers: {
          get: (name) => (String(name).toLowerCase() === 'date' ? new Date(NOW).toUTCString() : null)
        }
      }
    }
    const skewedNow = NOW + 10 * 60 * 1000
    const health = await check(fetchImpl, { now: () => skewedNow })

    expect(health.isValid).toBe(true)
    expect(health.quality).toBe('healthy')
    expect(health.lastCheckedAt).toBe(skewedNow)
  })

  test('rejects an implausibly future block timestamp', async () => {
    const futureTimestamp = NOW / 1000 + 61
    const health = await check(
      healthyFetch({
        eth_getBlockByNumber: {
          result: {
            number: BLOCK_NUMBER,
            timestamp: `0x${futureTimestamp.toString(16)}`,
            baseFeePerGas: '0x1'
          }
        }
      })
    )
    expect(health.isValid).toBe(false)
    expect(health.error).toBe('block-timestamp-in-future')
  })

  test('rejects malformed block numbers and base fees', async () => {
    const noBaseFee = await check(
      healthyFetch({
        eth_getBlockByNumber: {
          result: { number: BLOCK_NUMBER, timestamp: `0x${FRESH_TIMESTAMP.toString(16)}` }
        }
      })
    )
    expect(noBaseFee.error).toBe('invalid-block')

    const badNumber = await check(
      healthyFetch({
        eth_getBlockByNumber: {
          result: {
            number: '0xnot-a-number',
            timestamp: `0x${FRESH_TIMESTAMP.toString(16)}`,
            baseFeePerGas: '0x1'
          }
        }
      })
    )
    expect(badNumber.error).toBe('invalid-block')
  })

  test('rejects an RPC without feeHistory', async () => {
    const health = await check(healthyFetch({ eth_feeHistory: { rpcError: true } }))
    expect(health.isValid).toBe(false)
    expect(health.error).toBe('fee-history-unavailable')
    expect(health.capabilities.feeHistory.ok).toBe(false)
  })

  test('rejects malformed feeHistory base fees', async () => {
    const health = await check(healthyFetch({ eth_feeHistory: { result: { baseFeePerGas: ['0x1'] } } }))
    expect(health.isValid).toBe(false)
    expect(health.error).toBe('fee-history-unavailable')
  })

  test('rejects an RPC whose eth_call fails', async () => {
    const health = await check(healthyFetch({ eth_call: { rpcError: true } }))
    expect(health.isValid).toBe(false)
    expect(health.error).toBe('call-unavailable')
  })

  test.each(['eth_maxPriorityFeePerGas', 'eth_gasPrice'])(
    'keeps a usable RPC but marks it degraded when %s is unavailable',
    async (method) => {
      const health = await check(healthyFetch({ [method]: { rpcError: true } }))
      expect(health.isValid).toBe(true)
      expect(health.quality).toBe('degraded')
      expect(health.error).toBeNull()
    }
  )

  test.each([
    ['HTTP 429', { httpStatus: 429 }, 'chain-http-429'],
    ['invalid JSON', { invalidJson: true }, 'chain-invalid-json'],
    ['mismatched id', { result: '0x1', id: 999 }, 'chain-id-mismatch']
  ])('classifies %s as an invalid chain probe', async (_label, override, error) => {
    const health = await check(healthyFetch({ eth_chainId: override }))
    expect(health.isValid).toBe(false)
    expect(health.error).toBe(error)
  })
})

describe('RPC request deadlines and candidate ordering', () => {
  test('returns a structured timeout when an endpoint never responds', async () => {
    jest.useFakeTimers()
    try {
      const fetchImpl = jest.fn(() => new Promise(() => {}))
      const pending = rpcRequest({
        url: 'https://rpc.example.test',
        method: 'eth_chainId',
        fetchImpl,
        timeoutMs: 2500
      })
      jest.advanceTimersByTime(2500)
      await expect(pending).resolves.toMatchObject({ ok: false, result: null, error: 'timeout' })
    } finally {
      jest.useRealTimers()
    }
  })

  test('ranks healthy before degraded before invalid while preserving configured order', () => {
    const results = [
      { id: 'stale', quality: 'invalid' },
      { id: 'second-degraded', quality: 'degraded' },
      { id: 'first-degraded', quality: 'degraded' },
      { id: 'second-healthy', quality: 'healthy' },
      { id: 'first-healthy', quality: 'healthy' }
    ]
    const originalIds = results.map((result) => result.id)
    expect(rankRpcCandidates(results).map((result) => result.id)).toEqual([
      'second-healthy',
      'first-healthy',
      'second-degraded',
      'first-degraded',
      'stale'
    ])
    expect(results.map((result) => result.id)).toEqual(originalIds)
  })
})
