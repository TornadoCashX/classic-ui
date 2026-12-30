// Startup-only health checks for the mainnet RPC candidates.
// This module deliberately does not route requests or poll in the background.
// Unmeasured capabilities are null, not false.

export const MAINNET_CALL_TARGET = '0x12D66f87A04A9E220743712cE6d9bB1B5616B8Fc'
export const NEXT_INDEX_CALLDATA = '0xfc7e9c6f' // nextIndex()

export const MAINNET_RPC_HEALTH_DEFAULTS = Object.freeze({
  timeoutMs: 2500,
  maxBlockAgeMs: 180000,
  maxFutureSkewMs: 60000
})

const HEX = /^0x[0-9a-f]+$/i

function toSafeNumber(value) {
  if (typeof value !== 'string' || !HEX.test(value)) return null
  try {
    const parsed = BigInt(value)
    if (parsed < 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) return null
    return Number(parsed)
  } catch (e) {
    return null
  }
}

function errorCode(err) {
  if (!err) return 'unknown-error'
  if (err.code === 'timeout' || err.name === 'AbortError') return 'timeout'
  if (err.code === 'invalid-json') return 'invalid-json'
  if (err.code && err.code !== 'network-error') return err.code
  return 'network-error'
}

function responseDateMs(headers) {
  if (!headers) return null
  let value
  if (typeof headers.get === 'function') value = headers.get('date')
  else if (typeof headers.date === 'string') value = headers.date
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * One JSON-RPC request with its own deadline. HTTP and JSON-RPC errors become
 * structured results so health checks never leak rejected sibling promises.
 */
export async function rpcRequest({
  url,
  method,
  params = [],
  id = 1,
  timeoutMs = MAINNET_RPC_HEALTH_DEFAULTS.timeoutMs,
  fetchImpl = typeof fetch === 'function' ? fetch : undefined,
  now = Date.now
}) {
  const startedAt = now()
  const controller = typeof AbortController === 'undefined' ? null : new AbortController()
  let timer

  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (controller) controller.abort()
      const error = new Error('RPC request timed out')
      error.code = 'timeout'
      reject(error)
    }, timeoutMs)
  })

  const request = (async () => {
    if (typeof fetchImpl !== 'function') {
      const error = new Error('fetch is unavailable')
      error.code = 'fetch-unavailable'
      throw error
    }
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: controller ? controller.signal : undefined
    })
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`)
      error.code = `http-${response.status}`
      throw error
    }
    let payload
    try {
      payload = await response.json()
    } catch (e) {
      const error = new Error('Invalid JSON-RPC response')
      error.code = 'invalid-json'
      throw error
    }
    if (!payload || typeof payload !== 'object' || payload.jsonrpc !== '2.0') {
      const error = new Error('Invalid JSON-RPC envelope')
      error.code = 'invalid-response'
      throw error
    }
    if (payload.id !== id) {
      const error = new Error('Mismatched JSON-RPC id')
      error.code = 'id-mismatch'
      throw error
    }
    if (payload.error || !Object.prototype.hasOwnProperty.call(payload, 'result')) {
      const error = new Error('JSON-RPC error')
      error.code = payload.error && payload.error.code ? `rpc-error-${payload.error.code}` : 'rpc-error'
      throw error
    }
    return { result: payload.result, serverTimeMs: responseDateMs(response.headers) }
  })()

  try {
    const response = await Promise.race([request, timeout])
    return {
      ok: true,
      result: response.result,
      error: null,
      latencyMs: Math.max(0, now() - startedAt),
      serverTimeMs: response.serverTimeMs
    }
  } catch (err) {
    return { ok: false, result: null, error: errorCode(err), latencyMs: Math.max(0, now() - startedAt) }
  } finally {
    clearTimeout(timer)
  }
}

function observation(ok, checkedAt) {
  return { ok: Boolean(ok), checkedAt }
}

/**
 * Probe chain id, block freshness, an eth_call, and mainnet fee methods.
 * Core requirements are chain id, a fresh block, eth_call, and feeHistory.
 * Missing maxPriority or gasPrice keeps an otherwise usable RPC "degraded".
 */
export async function checkMainnetRpcHealth(
  url,
  {
    id = 'rpc',
    expectedChainId = 1,
    timeoutMs = MAINNET_RPC_HEALTH_DEFAULTS.timeoutMs,
    maxBlockAgeMs = MAINNET_RPC_HEALTH_DEFAULTS.maxBlockAgeMs,
    maxFutureSkewMs = MAINNET_RPC_HEALTH_DEFAULTS.maxFutureSkewMs,
    callTarget = MAINNET_CALL_TARGET,
    callData = NEXT_INDEX_CALLDATA,
    fetchImpl = typeof fetch === 'function' ? fetch : undefined,
    now = Date.now
  } = {}
) {
  const startedAt = now()
  const request = (method, params, requestId) =>
    rpcRequest({ url, method, params, id: requestId, timeoutMs, fetchImpl, now })

  const [chain, block, call, feeHistory, maxPriority, gasPrice] = await Promise.all([
    request('eth_chainId', [], 1),
    request('eth_getBlockByNumber', ['latest', false], 2),
    request('eth_call', [{ to: callTarget, data: callData }, 'latest'], 3),
    request('eth_feeHistory', ['0x1', 'latest', [50]], 4),
    request('eth_maxPriorityFeePerGas', [], 5),
    request('eth_gasPrice', [], 6)
  ])
  const checkedAt = now()
  const chainId = chain.ok ? toSafeNumber(chain.result) : null
  const chainOk = chainId === Number(expectedChainId)
  const blockNumber = block.ok && block.result ? toSafeNumber(block.result.number) : null
  const blockTimestamp = block.ok && block.result ? toSafeNumber(block.result.timestamp) : null
  const baseFeePerGas = block.ok && block.result ? toSafeNumber(block.result.baseFeePerGas) : null
  const blockValid = blockNumber !== null && blockTimestamp !== null && baseFeePerGas !== null
  // Prefer the RPC's HTTP Date header as the freshness reference. This keeps
  // the check usable when the user's device clock is skewed; mocks/providers
  // without a Date header fall back to the local clock.
  const freshnessReference = (block.serverTimeMs || checkedAt) - blockTimestamp * 1000
  const ageMs = blockValid ? freshnessReference : null
  const blockFresh = blockValid && ageMs <= maxBlockAgeMs && ageMs >= -Math.abs(maxFutureSkewMs)
  const callOk = call.ok && typeof call.result === 'string' && HEX.test(call.result)
  const feeHistoryOk =
    feeHistory.ok &&
    Boolean(feeHistory.result) &&
    Array.isArray(feeHistory.result.baseFeePerGas) &&
    feeHistory.result.baseFeePerGas.length >= 2 &&
    feeHistory.result.baseFeePerGas.every((value) => typeof value === 'string' && HEX.test(value))
  const maxPriorityOk =
    maxPriority.ok && typeof maxPriority.result === 'string' && HEX.test(maxPriority.result)
  const gasPriceOk = gasPrice.ok && typeof gasPrice.result === 'string' && HEX.test(gasPrice.result)

  const capabilities = {
    call: observation(callOk, checkedAt),
    feeHistory: observation(feeHistoryOk, checkedAt),
    maxPriority: observation(maxPriorityOk, checkedAt),
    gasPrice: observation(gasPriceOk, checkedAt),
    // Not measured by the startup check. null means unknown, not unsupported.
    getLogs: { ok: null, checkedAt: null, maxRange: null },
    archiveState: { ok: null, checkedAt: null }
  }

  let error = null
  if (!chain.ok) error = `chain-${chain.error}`
  else if (!chainOk) error = 'wrong-chain'
  else if (!block.ok) error = `block-${block.error}`
  else if (!blockValid) error = 'invalid-block'
  else if (!blockFresh) error = ageMs < 0 ? 'block-timestamp-in-future' : 'stale-block'
  else if (!callOk) error = 'call-unavailable'
  else if (!feeHistoryOk) error = 'fee-history-unavailable'

  const isValid = error === null
  const quality = isValid ? (maxPriorityOk && gasPriceOk ? 'healthy' : 'degraded') : 'invalid'
  const measuredLatencies = [chain, block, call, feeHistory, maxPriority, gasPrice]
    .filter((result) => result.ok)
    .map((result) => result.latencyMs)

  return {
    id,
    url,
    isValid,
    quality,
    latencyMs: measuredLatencies.length ? Math.max(...measuredLatencies) : null,
    blockNumber,
    blockTimestamp,
    baseFeePerGas,
    lastCheckedAt: checkedAt,
    capabilities,
    error,
    failures: { chain, block, call, feeHistory, maxPriority, gasPrice },
    durationMs: Math.max(0, checkedAt - startedAt)
  }
}

/**
 * Stable ordering: healthy before degraded before invalid, then configured
 * order. Latency is diagnostic only and never overrides operator priority.
 */
export function rankRpcCandidates(results) {
  const weight = { healthy: 0, degraded: 1, invalid: 2 }
  return results
    .map((result, index) => ({ result, index }))
    .sort((a, b) => {
      const aWeight = weight[a.result.quality] ?? 2
      const bWeight = weight[b.result.quality] ?? 2
      return aWeight - bWeight || a.index - b.index
    })
    .map(({ result }) => result)
}
