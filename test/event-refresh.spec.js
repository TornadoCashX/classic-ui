/* eslint-disable require-await */
import { fetchEventsAdaptive, isRangeLimitError } from '@/scripts/helpers/eventRanges'
import { fetchGraphBackfill, graphRequest } from '@/scripts/helpers/graphBackfill'

const blocks = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ blockNumber: from + index }))

describe('adaptive RPC head', () => {
  test.each([
    'Returned error: request exceeds the allowed range or size; narrow the request',
    'Returned error: query block range exceeds server limit, narrow your filter: 1000',
    'query returned more than 10000 results'
  ])('recognizes range or response-size limits: %s', (message) => {
    expect(isRangeLimitError(message)).toBe(true)
  })

  test.each(['rate limit exceeded', 'too many requests', 'request timeout', 'status code 429'])(
    'does not classify transient errors as range limits: %s',
    (message) => {
      expect(isRangeLimitError(message)).toBe(false)
    }
  )

  test('splits rejected ranges with inclusive, gap-free boundaries', async () => {
    const contract = {
      getPastEvents: jest.fn(async (_type, { fromBlock, toBlock }) => {
        if (toBlock - fromBlock + 1 > 10) {
          throw new Error('query block range exceeds server limit, narrow your filter: 10')
        }
        if (toBlock - fromBlock + 1 > 5) {
          throw new Error('request exceeds the allowed range or size; narrow the request')
        }
        return blocks(fromBlock, toBlock)
      })
    }
    const result = await fetchEventsAdaptive({
      contract,
      type: 'Deposit',
      fromBlock: 1,
      toBlock: 40,
      delayMs: 0,
      backoffMs: 0
    })

    expect(result.map((event) => event.blockNumber)).toEqual(blocks(1, 40).map((event) => event.blockNumber))
  })

  test('retries rate limits on the same range', async () => {
    const contract = {
      getPastEvents: jest
        .fn()
        .mockRejectedValueOnce(new Error('rate limit exceeded'))
        .mockImplementation(async (_type, { fromBlock, toBlock }) => blocks(fromBlock, toBlock))
    }
    const retries = []
    const result = await fetchEventsAdaptive({
      contract,
      type: 'Deposit',
      fromBlock: 10,
      toBlock: 12,
      delayMs: 0,
      backoffMs: 0,
      onRetry: (event) => retries.push(event)
    })

    expect(retries).toHaveLength(1)
    expect(contract.getPastEvents).toHaveBeenCalledTimes(2)
    expect(result.map((event) => event.blockNumber)).toEqual([10, 11, 12])
  })

  test('persistent rate limits fail after bounded retries without recursively splitting traffic', async () => {
    const contract = {
      getPastEvents: jest.fn(async () => {
        throw new Error('rate limit exceeded')
      })
    }
    await expect(
      fetchEventsAdaptive({
        contract,
        type: 'Withdrawal',
        fromBlock: 1,
        toBlock: 10000,
        delayMs: 0,
        backoffMs: 0,
        maxRetries: 2
      })
    ).rejects.toThrow('Failed to fetch Withdrawal events for blocks 1-10000')
    expect(contract.getPastEvents).toHaveBeenCalledTimes(3)
  })

  test('rejects instead of returning partial data when one block keeps failing', async () => {
    const contract = {
      getPastEvents: jest.fn(async (_type, { fromBlock, toBlock }) => {
        if (fromBlock <= 2 && toBlock >= 2) throw new Error('request exceeds the allowed range or size')
        return blocks(fromBlock, toBlock)
      })
    }
    await expect(
      fetchEventsAdaptive({
        contract,
        type: 'Deposit',
        fromBlock: 1,
        toBlock: 4,
        delayMs: 0,
        backoffMs: 0,
        maxRetries: 0
      })
    ).rejects.toThrow('Failed to fetch Deposit events for blocks 2-2')
  })
})

describe('The Graph historical backfill', () => {
  const endpoint = 'https://graph.example/subgraph'
  const rows = [
    {
      id: 'id-a',
      index: '0',
      timestamp: '1',
      commitment: '0xaa',
      blockNumber: '100',
      transactionHash: '0x01'
    },
    {
      id: 'id-b',
      index: '1',
      timestamp: '2',
      commitment: '0xbb',
      blockNumber: '101',
      transactionHash: '0x02'
    },
    {
      id: 'id-c',
      index: '2',
      timestamp: '3',
      commitment: '0xcc',
      blockNumber: '102',
      transactionHash: '0x03'
    }
  ]

  test('the Graph deadline also covers a response body that stalls after headers', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: () => new Promise(() => {})
    }))
    await expect(
      graphRequest({
        endpoint,
        query: '{ _meta { block { number } } }',
        fetchImpl,
        timeoutMs: 20,
        maxRetries: 0,
        backoffMs: 0
      })
    ).rejects.toThrow('Graph request timed out after 20ms')
    expect(fetchImpl).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({ timeout: 20, signal: expect.anything() })
    )
  })

  test('uses immutable entity IDs across pages and maps deposit fields', async () => {
    const calls = []
    const fetchImpl = jest.fn(async (_url, options) => {
      const body = JSON.parse(options.body)
      calls.push(body.variables)
      const after = body.variables.afterId
      const remaining = rows.filter((row) => row.id > after)
      return {
        ok: true,
        json: async () => ({ data: { deposits: remaining.slice(0, body.variables.first) } })
      }
    })
    const result = await fetchGraphBackfill({
      endpoint,
      eventName: 'Deposit',
      currency: 'eth',
      amount: '0.1',
      fromBlock: 100,
      toBlock: 200,
      pageSize: 2,
      fetchImpl
    })

    expect(calls.map((call) => call.afterId)).toEqual(['', 'id-b'])
    expect(
      calls.every((call) => call.fromBlock === 100 && call.toBlock === 200 && call.amount === '0.1')
    ).toBe(true)
    expect(result).toEqual([
      { timestamp: 1, commitment: '0xaa', blockNumber: 100, transactionHash: '0x01', leafIndex: 0 },
      { timestamp: 2, commitment: '0xbb', blockNumber: 101, transactionHash: '0x02', leafIndex: 1 },
      { timestamp: 3, commitment: '0xcc', blockNumber: 102, transactionHash: '0x03', leafIndex: 2 }
    ])
  })

  test('fails on Graph errors instead of returning a partial backfill', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => ({ errors: [{ message: 'indexing error' }] })
    }))
    await expect(
      fetchGraphBackfill({
        endpoint,
        eventName: 'Deposit',
        currency: 'eth',
        amount: '0.1',
        fromBlock: 100,
        toBlock: 200,
        fetchImpl,
        maxRetries: 0,
        backoffMs: 0
      })
    ).rejects.toThrow('Graph error: indexing error')
  })

  test('maps encrypted-note Graph entities using immutable ids', async () => {
    const fetchImpl = jest.fn(async (_url, options) => {
      const body = JSON.parse(options.body)
      return {
        ok: true,
        json: async () => ({
          data: {
            encryptedNotes:
              body.variables.afterId === ''
                ? [
                    {
                      id: 'note-a',
                      blockNumber: '150',
                      transactionHash: '0x' + '12'.repeat(32),
                      encryptedNote: '0xcipher'
                    }
                  ]
                : []
          }
        })
      }
    })
    const result = await fetchGraphBackfill({
      endpoint,
      eventName: 'EncryptedNote',
      fromBlock: 150,
      toBlock: 160,
      pageSize: 1,
      fetchImpl
    })
    expect(fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).variables.afterId)).toEqual([
      '',
      'note-a'
    ])
    expect(result).toEqual([{ txHash: '0x' + '12'.repeat(32), blockNumber: 150, encryptedNote: '0xcipher' }])
  })
})
