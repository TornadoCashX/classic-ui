import nodeFetch from 'node-fetch'

// Node-side Graph client used only by the cache refresh scripts. It does not
// depend on browser storage or the frontend Apollo client.
export const GRAPH_ENDPOINTS = {
  1: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/Ec6fVMDVqXTDQZ3c4jxcyV3zBXqkdgMWfhdtCgtqn7Sh',
  10: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/GvkbnEVhLD6KArXpEzLFtSKRmspBW29ApKFqR5FjuP2P',
  56: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/CiwGzefDBZCavXRPnwarnnF8xDDoLw4boBuySomJWYnV',
  61: 'https://graph.torndao.com/subgraphs/name/tornadocash/etc-tornado-subgraph',
  100: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/F1m8vxuGatCBRvP8fPnnWUJ1oK7kfE1DGdRacqoamLjF',
  137: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/HUMgwMYNrPQpnBJgesFXyy5u6jSiJ6u5nNWQng9ayCmD',
  42161: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/8x8o6XFAqYZmiPwrJ51UxGTaZLYyW1fFtghvsEy7a1KJ',
  43114: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/CqUYVKJT9Jsyt7qnGNrf4FJNHw75ZbFGuzaJgqdaFASo',
  11155111: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/8kJGz92AYUm72wfyUoze1as3E11ynDSTZM8emiRWrRPy'
}

const DEFAULT_GRAPH_API_KEY = '6a217817dd87d33db10beed79b044a91'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function getGraphEndpoint(netId) {
  const template = GRAPH_ENDPOINTS[Number(netId)]
  if (!template) throw new Error(`No Graph endpoint configured for chain ${netId}`)
  if (!template.includes('{apiKey}')) return template
  return template.replace('{apiKey}', process.env.GRAPH_API_KEY || DEFAULT_GRAPH_API_KEY)
}

export async function graphRequest({
  endpoint,
  query,
  variables,
  fetchImpl = nodeFetch,
  maxRetries = 4,
  backoffMs = 750,
  timeoutMs = 20000,
  onRetry
}) {
  let lastError
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      let timer
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (controller) controller.abort()
          reject(new Error(`Graph request timed out after ${timeoutMs}ms`))
        }, timeoutMs)
      })
      let response
      let payload
      try {
        const request = async () => {
          const result = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query, variables }),
            timeout: timeoutMs,
            signal: controller ? controller.signal : undefined
          })
          return { response: result, payload: await result.json().catch(() => null) }
        }
        ;({ response, payload } = await Promise.race([request(), timeout]))
      } finally {
        clearTimeout(timer)
      }
      if (!response.ok) {
        throw new Error(`Graph HTTP ${response.status}: ${(payload && payload.message) || 'request failed'}`)
      }
      if (!payload || (payload.errors && payload.errors.length)) {
        throw new Error(
          `Graph error: ${((payload && payload.errors) || []).map((e) => e.message).join('; ')}`
        )
      }
      return payload.data
    } catch (err) {
      lastError = err
      if (attempt >= maxRetries) break
      const waitMs = backoffMs * 2 ** attempt
      if (onRetry) onRetry({ attempt: attempt + 1, waitMs, error: err.message })
      await sleep(waitMs)
    }
  }
  throw lastError
}

const DEPOSITS_QUERY = `
  query getDeposits($currency: String!, $amount: String!, $first: Int!, $fromBlock: Int!, $toBlock: Int!, $afterId: ID!) {
    deposits(first: $first, orderBy: id, orderDirection: asc, where: {
      currency: $currency,
      amount: $amount,
      blockNumber_gte: $fromBlock,
      blockNumber_lte: $toBlock,
      id_gt: $afterId
    }) { id index timestamp commitment blockNumber transactionHash }
  }
`

const WITHDRAWALS_QUERY = `
  query getWithdrawals($currency: String!, $amount: String!, $first: Int!, $fromBlock: Int!, $toBlock: Int!, $afterId: ID!) {
    withdrawals(first: $first, orderBy: id, orderDirection: asc, where: {
      currency: $currency,
      amount: $amount,
      blockNumber_gte: $fromBlock,
      blockNumber_lte: $toBlock,
      id_gt: $afterId
    }) { id to fee nullifier timestamp blockNumber transactionHash }
  }
`

const META_QUERY = `query { _meta { block { number } } }`

const ENCRYPTED_QUERY = `
  query getEncryptedNotes($first: Int!, $fromBlock: Int!, $toBlock: Int!, $afterId: ID!) {
    encryptedNotes(first: $first, orderBy: id, orderDirection: asc, where: {
      blockNumber_gte: $fromBlock,
      blockNumber_lte: $toBlock,
      id_gt: $afterId
    }) { id blockNumber transactionHash encryptedNote }
  }
`

export async function getGraphBlock({ endpoint, fetchImpl = nodeFetch, onRetry }) {
  const data = await graphRequest({ endpoint, query: META_QUERY, fetchImpl, onRetry })
  const block = Number(data && data._meta && data._meta.block && data._meta.block.number)
  if (!Number.isSafeInteger(block) || block <= 0) throw new Error('Graph returned an invalid _meta block')
  return block
}

/**
 * Backfill an inclusive historical range using immutable entity IDs as cursor.
 * This is stable even when one block contains more events than a page.
 */
export async function fetchGraphBackfill({
  endpoint,
  eventName,
  currency,
  amount,
  fromBlock,
  toBlock,
  pageSize = 1000,
  fetchImpl = nodeFetch,
  maxRetries = 4,
  backoffMs = 750,
  timeoutMs = 20000,
  onRetry,
  onPage
}) {
  if (fromBlock > toBlock) return []
  const isDeposit = eventName === 'Deposit'
  const isEncrypted = eventName === 'EncryptedNote'
  const query = isDeposit ? DEPOSITS_QUERY : isEncrypted ? ENCRYPTED_QUERY : WITHDRAWALS_QUERY
  const field = isDeposit ? 'deposits' : isEncrypted ? 'encryptedNotes' : 'withdrawals'
  const records = new Map()
  let afterId = ''
  let pages = 0

  while (true) {
    const data = await graphRequest({
      endpoint,
      query,
      variables: { currency, amount: String(amount), first: pageSize, fromBlock, toBlock, afterId },
      fetchImpl,
      maxRetries,
      backoffMs,
      timeoutMs,
      onRetry
    })
    const rows = data && data[field]
    if (!Array.isArray(rows)) throw new Error(`Graph response is missing ${field}`)
    pages++
    let added = 0

    for (const row of rows) {
      const event = isEncrypted
        ? {
            txHash: row.transactionHash,
            blockNumber: Number(row.blockNumber),
            encryptedNote: row.encryptedNote
          }
        : isDeposit
        ? {
            timestamp: Number(row.timestamp),
            commitment: row.commitment,
            blockNumber: Number(row.blockNumber),
            transactionHash: row.transactionHash,
            leafIndex: Number(row.index)
          }
        : {
            to: row.to,
            fee: row.fee,
            timestamp: Number(row.timestamp),
            nullifierHash: row.nullifier,
            blockNumber: Number(row.blockNumber),
            transactionHash: row.transactionHash
          }
      const key = isEncrypted
        ? `id:${row.id}`
        : isDeposit
        ? `index:${event.leafIndex}`
        : `nullifier:${String(event.nullifierHash).toLowerCase()}`
      if (!records.has(key)) {
        records.set(key, event)
        added++
      }
    }
    if (onPage) onPage({ pages, rows: rows.length, unique: records.size })
    if (rows.length < pageSize) break
    const nextAfterId = rows[rows.length - 1].id
    if (!nextAfterId || nextAfterId === afterId || added === 0) {
      throw new Error(`Graph pagination cannot advance after id ${afterId || '<empty>'}`)
    }
    afterId = nextAfterId
  }

  return Array.from(records.values()).sort((a, b) =>
    isDeposit ? a.leafIndex - b.leafIndex : a.blockNumber - b.blockNumber
  )
}
