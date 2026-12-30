const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const RATE_ERROR = /rate.?limit|too many requests|status code 429|timeout|timed out|temporarily/i
const RANGE_ERROR = /range|size|too wide|exceed|narrow|too many results|more than \d+ results/i

export function isRangeLimitError(message) {
  if (!message || RATE_ERROR.test(message)) return false
  return RANGE_ERROR.test(message)
}

/**
 * Fetch an inclusive block range without silently dropping failed chunks.
 * Range/size errors recursively split the range. Rate-limit and transient
 * errors retry the same range with backoff. A single failing block is fatal.
 */
export function fetchEventsAdaptive({
  contract,
  type,
  fromBlock,
  toBlock,
  delayMs = 200,
  maxRetries = 3,
  backoffMs = 500,
  onSplit,
  onRetry
}) {
  const fetchRange = async (from, to, attempt = 0) => {
    try {
      if (delayMs > 0) await sleep(delayMs)
      const events = await contract.getPastEvents(type, { fromBlock: from, toBlock: to })
      return events || []
    } catch (err) {
      const message = (err && err.message) || String(err)
      const split = from < to && (isRangeLimitError(message) || attempt >= maxRetries)

      if (split) {
        const middle = Math.floor((from + to) / 2)
        if (onSplit) onSplit({ fromBlock: from, toBlock: to, nextSize: middle - from + 1, error: message })
        const left = await fetchRange(from, middle)
        const right = await fetchRange(middle + 1, to)
        return left.concat(right)
      }

      if (attempt < maxRetries) {
        const waitMs = backoffMs * 2 ** attempt
        if (onRetry) onRetry({ fromBlock: from, toBlock: to, attempt: attempt + 1, waitMs, error: message })
        await sleep(waitMs)
        return fetchRange(from, to, attempt + 1)
      }

      throw new Error(`Failed to fetch ${type} events for blocks ${from}-${to}: ${message}`)
    }
  }

  if (fromBlock > toBlock) return []
  return fetchRange(fromBlock, toBlock)
}
