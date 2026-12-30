import fs from 'fs'
import zlib from 'zlib'
import Web3 from 'web3'

import networkConfig from '../../networkConfig'
import { fetchEventsAdaptive } from './eventRanges'

export function download({ name, directory }) {
  const path = `${directory}${name}.gz`.replace(/[^/\\]+$/, (fileName) => fileName.toLowerCase())

  const data = fs.readFileSync(path, { flag: 'as+' })
  const content = zlib.inflateSync(data)

  return content
}

export function loadCachedEvents({ name, directory, deployedBlock }) {
  try {
    const module = download({ contentType: 'string', directory, name })

    if (module) {
      const events = JSON.parse(module)

      return {
        events,
        lastBlock: events[events.length - 1].blockNumber
      }
    }
  } catch (err) {
    console.error(`Method loadCachedEvents has error: ${err.message}`)
    return {
      events: [],
      lastBlock: deployedBlock
    }
  }
}

export async function getPastEvents({
  type,
  fromBlock,
  toBlock: requestedToBlock,
  netId,
  events,
  contractAttrs
}) {
  let [{ url: rpcUrl }] = Object.values(networkConfig[`netId${netId}`].rpcUrls)
  rpcUrl = process.env.UPDATE_RPC_URL || process.env.CUSTOM_RPC_URL || rpcUrl

  const provider = new Web3.providers.HttpProvider(rpcUrl)
  const web3 = new Web3(provider)
  const contract = new web3.eth.Contract(...contractAttrs)

  let toBlock = requestedToBlock
  if (typeof toBlock === 'undefined') {
    const currentBlockNumber = await web3.eth.getBlockNumber()
    // PoS networks index blocks too fast, so a buffer is needed.
    toBlock = currentBlockNumber - 3
  }
  if (fromBlock > toBlock) return events || []

  console.log(`Fetching ${type}, chainId - ${netId}, blocks ${fromBlock}-${toBlock}`)
  const downloadedEvents = await fetchEventsAdaptive({
    contract,
    type,
    fromBlock,
    toBlock,
    delayMs: 200,
    maxRetries: 3,
    backoffMs: 500,
    onSplit: ({ fromBlock: from, toBlock: to, nextSize, error }) => {
      console.warn(`${type} range ${from}-${to} rejected (${error}); splitting to <= ${nextSize} blocks`)
    },
    onRetry: ({ fromBlock: from, toBlock: to, attempt, waitMs, error }) => {
      console.warn(`${type} range ${from}-${to} retry ${attempt} after ${waitMs}ms (${error})`)
    }
  })
  console.log('downloaded events count - ', downloadedEvents.length)
  return (events || []).concat(downloadedEvents)
}
