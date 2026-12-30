import 'dotenv/config'

import Web3 from 'web3'
import { MerkleTree } from '@tornado/fixed-merkle-tree'
import { buildMimcSponge } from 'circomlibjs'

import networkConfig, { enabledChains } from '../networkConfig'
import ABI from '../abis/Instance.abi.json'
import { fetchEventsAdaptive } from './helpers/eventRanges'
import { fetchGraphBackfill, getGraphBlock, getGraphEndpoint } from './helpers/graphBackfill'
import { getRefreshStartBlock, readEventCache, writeEventCacheAtomically } from './helpers/eventCache'

const EVENTS_PATH = './static/events/'
const OUTPUT_PATH = process.env.UPDATE_EVENTS_OUTPUT_DIR || EVENTS_PATH
const TREE_LEVELS = 20
const BLOCK_SAFETY_BUFFER = 3
const MAX_WITHDRAWAL_RANGE = 10000
const RPC_TAIL_BLOCKS = Number(process.env.UPDATE_RPC_TAIL_BLOCKS || 10)

function parseArg(netId, tokenOrEvent) {
  const { tokens } = networkConfig[`netId${netId}`]
  const keys = Object.keys(tokens)
  if (tokenOrEvent !== undefined) {
    const lower = tokenOrEvent.toLowerCase()
    return keys.includes(lower)
      ? { token: lower }
      : { event: lower[0].toUpperCase() + lower.slice(1).toLowerCase() }
  } else return undefined
}

function parseDepositEvent({ blockNumber, transactionHash, returnValues }) {
  const { commitment, leafIndex, timestamp } = returnValues
  return {
    timestamp: Number(timestamp),
    commitment,
    blockNumber: Number(blockNumber),
    transactionHash,
    leafIndex: Number(leafIndex)
  }
}

function parseWithdrawalEvent({ blockNumber, transactionHash, returnValues }) {
  const { nullifierHash, to, fee } = returnValues
  return {
    to,
    fee,
    blockNumber: Number(blockNumber),
    nullifierHash,
    transactionHash
  }
}

function normalizeHex(value) {
  return String(value || '').toLowerCase()
}

function assertEventIdentity(existing, incoming) {
  if (
    existing.transactionHash &&
    normalizeHex(existing.transactionHash) !== normalizeHex(incoming.transactionHash)
  ) {
    throw new Error(`Conflicting duplicate event at block ${incoming.blockNumber}`)
  }
}

function validateDeposits(events) {
  if (!Array.isArray(events)) throw new Error('Deposit validation: invalid event set')
  let previousBlock = -1
  events.forEach((event, index) => {
    if (event.leafIndex !== index) {
      throw new Error(`Deposit validation: expected leafIndex ${index}, got ${event.leafIndex}`)
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(event.commitment || '')) {
      throw new Error(`Deposit validation: invalid commitment at leaf ${index}`)
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(event.transactionHash || '')) {
      throw new Error(`Deposit validation: invalid transaction hash at leaf ${index}`)
    }
    if (!Number.isSafeInteger(event.blockNumber) || event.blockNumber < previousBlock) {
      throw new Error(`Deposit validation: non-monotonic block at leaf ${index}`)
    }
    previousBlock = event.blockNumber
  })
}

function validateWithdrawals(events) {
  if (!Array.isArray(events)) throw new Error('Withdrawal validation: invalid event set')
  if (events.length === 0) return
  const seen = new Set()
  let previousBlock = -1
  for (const event of events) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(event.nullifierHash || '')) {
      throw new Error(`Withdrawal validation: invalid nullifier at block ${event.blockNumber}`)
    }
    const key = normalizeHex(event.nullifierHash)
    if (seen.has(key)) throw new Error(`Withdrawal validation: duplicate nullifier ${event.nullifierHash}`)
    seen.add(key)
    if (!/^0x[0-9a-fA-F]{40}$/.test(event.to || '')) {
      throw new Error(`Withdrawal validation: invalid recipient for ${event.nullifierHash}`)
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(event.transactionHash || '')) {
      throw new Error(`Withdrawal validation: invalid transaction hash for ${event.nullifierHash}`)
    }
    if (!Number.isSafeInteger(event.blockNumber) || event.blockNumber < previousBlock) {
      throw new Error(`Withdrawal validation: non-monotonic block for ${event.nullifierHash}`)
    }
    previousBlock = event.blockNumber
  }
}

function mergeDeposits(cachedEvents, graphEvents, rpcEvents) {
  const byLeaf = new Map()
  for (const event of [...cachedEvents, ...graphEvents, ...rpcEvents]) {
    const existing = byLeaf.get(event.leafIndex)
    if (existing) assertEventIdentity(existing, event)
    else byLeaf.set(event.leafIndex, event)
  }
  return Array.from(byLeaf.values()).sort((a, b) => a.leafIndex - b.leafIndex)
}

function mergeWithdrawals(cachedEvents, graphEvents, rpcEvents) {
  const byNullifier = new Map()
  for (const event of [...cachedEvents, ...graphEvents, ...rpcEvents]) {
    const key = normalizeHex(event.nullifierHash)
    const existing = byNullifier.get(key)
    if (existing) assertEventIdentity(existing, event)
    else byNullifier.set(key, event)
  }
  return Array.from(byNullifier.values()).sort((a, b) => a.blockNumber - b.blockNumber)
}

async function fetchRpcHead({ web3, address, eventName, fromBlock, toBlock, parser }) {
  if (fromBlock > toBlock) return []
  const contract = new web3.eth.Contract(ABI, address)
  let cursor = fromBlock
  const events = []
  while (cursor <= toBlock) {
    const rangeTo = Math.min(cursor + MAX_WITHDRAWAL_RANGE - 1, toBlock)
    console.log(`RPC head ${eventName}: ${cursor}-${rangeTo}`)
    const logs = await fetchEventsAdaptive({
      contract,
      type: eventName,
      fromBlock: cursor,
      toBlock: rangeTo,
      onSplit: ({ fromBlock, toBlock: failedTo, nextSize, error }) => {
        console.warn(
          `RPC range ${fromBlock}-${failedTo} rejected (${error}); splitting to <= ${nextSize} blocks`
        )
      },
      onRetry: ({ fromBlock, toBlock: retryTo, attempt, waitMs, error }) => {
        console.warn(`RPC range ${fromBlock}-${retryTo} retry ${attempt} after ${waitMs}ms (${error})`)
      }
    })
    events.push(...logs.map(parser))
    cursor = rangeTo + 1
  }
  return events
}

async function validateDepositsOnChain({ web3, address, events, blockNumber, hashFunction }) {
  const contract = new web3.eth.Contract(ABI, address)
  const [nextIndexRaw, lastRoot] = await Promise.all([
    contract.methods.nextIndex().call({}, blockNumber),
    contract.methods.getLastRoot().call({}, blockNumber)
  ])
  const nextIndex = Number(nextIndexRaw)
  if (nextIndex !== events.length) {
    throw new Error(`On-chain validation: nextIndex=${nextIndex}, merged events=${events.length}`)
  }
  const tree = new MerkleTree(
    TREE_LEVELS,
    events.map((event) => event.commitment),
    {
      zeroElement: '21663839004416932945382355908790599225266501822907911457504978515578255421292',
      hashFunction
    }
  )
  const rootHex = `0x${BigInt(tree.root.toString())
    .toString(16)
    .padStart(64, '0')}`
  if (normalizeHex(rootHex) !== normalizeHex(lastRoot)) {
    throw new Error(`On-chain validation: rebuilt root ${rootHex} != getLastRoot ${lastRoot}`)
  }
  return { nextIndex, root: rootHex }
}

async function validateWithdrawalsOnChain({ web3, address, events, blockNumber }) {
  if (events.length === 0) return
  const contract = new web3.eth.Contract(ABI, address)
  // Graph supplies historical events; verify a deterministic sample directly
  // against the contract at the snapshot block in addition to structural checks.
  const indexes = new Set([0, events.length - 1])
  const step = Math.max(1, Math.floor(events.length / 4))
  for (let i = step; i < events.length; i += step) indexes.add(i)
  for (const index of indexes) {
    const event = events[index]
    const spent = await contract.methods.isSpent(event.nullifierHash).call({}, blockNumber)
    if (!spent) throw new Error(`On-chain validation: nullifier ${event.nullifierHash} is not spent`)
  }
}

const WITHDRAWAL_EVENT_ABI = ABI.find((item) => item.type === 'event' && item.name === 'Withdrawal')

/**
 * A cached withdrawal absent from the fresh Graph result cannot silently win
 * (possibly corrupt metadata) nor be dropped (Graph may omit a real event).
 * Recover its authoritative fields from the successful transaction receipt.
 */
async function recoverCachedWithdrawalFromReceipt({ web3, address, event }) {
  let receipt = null
  for (let attempt = 0; attempt < 4; attempt++) {
    receipt = await web3.eth.getTransactionReceipt(event.transactionHash).catch(() => null)
    if (receipt && Array.isArray(receipt.logs)) break
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
  }
  if (!receipt || !Array.isArray(receipt.logs)) {
    throw new Error(
      `Cached withdrawal ${event.transactionHash} is absent from Graph and its receipt is unavailable`
    )
  }
  if (receipt.status === false || receipt.status === '0x0' || Number(receipt.status) === 0) {
    throw new Error(`Cached withdrawal ${event.transactionHash} has a failed receipt`)
  }
  const signature = normalizeHex(web3.eth.abi.encodeEventSignature(WITHDRAWAL_EVENT_ABI))
  const log = receipt.logs.find((entry) => {
    if (normalizeHex(entry.address) !== normalizeHex(address)) return false
    if (!entry.topics || normalizeHex(entry.topics[0]) !== signature) return false
    try {
      const decoded = web3.eth.abi.decodeLog(WITHDRAWAL_EVENT_ABI.inputs, entry.data, entry.topics.slice(1))
      return normalizeHex(decoded.nullifierHash) === normalizeHex(event.nullifierHash)
    } catch (err) {
      return false
    }
  })
  if (!log) {
    throw new Error(
      `Cached withdrawal ${event.transactionHash} has no matching Withdrawal log for ${event.nullifierHash}`
    )
  }
  const decoded = web3.eth.abi.decodeLog(WITHDRAWAL_EVENT_ABI.inputs, log.data, log.topics.slice(1))
  const blockNumber = Number(receipt.blockNumber)
  const block = await web3.eth.getBlock(blockNumber)
  return {
    to: decoded.to,
    fee: String(decoded.fee),
    timestamp: Number(block.timestamp),
    nullifierHash: decoded.nullifierHash,
    blockNumber,
    transactionHash: log.transactionHash || receipt.transactionHash || event.transactionHash
  }
}

async function main(netId, chosenToken, chosenEvent) {
  const { tokens, rpcUrls, deployedBlock } = networkConfig[`netId${netId}`]
  const rpcUrl = process.env.UPDATE_RPC_URL || process.env.CUSTOM_RPC_URL || Object.values(rpcUrls)[0].url
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl))
  const latestBlock = await web3.eth.getBlockNumber()
  const targetBlock = latestBlock - BLOCK_SAFETY_BUFFER
  const graphEndpoint = getGraphEndpoint(netId)
  const graphMetaBlock = await getGraphBlock({ endpoint: graphEndpoint })
  const graphCoverageTo = Math.min(graphMetaBlock - RPC_TAIL_BLOCKS, targetBlock)
  const mimcSponge = await buildMimcSponge()
  const hashFunction = (left, right) =>
    mimcSponge.F.toString(mimcSponge.multiHash([BigInt(left), BigInt(right)]))

  console.log(
    `RPC target block: ${targetBlock}; Graph indexed block: ${graphMetaBlock}; Graph coverage capped at ${graphCoverageTo}; RPC tail blocks: ${RPC_TAIL_BLOCKS}`
  )
  const tokenSymbols = chosenToken !== undefined ? [chosenToken] : Object.keys(tokens)
  const eventNames = chosenEvent !== undefined ? [chosenEvent] : ['Deposit', 'Withdrawal']

  for (const eventName of eventNames) {
    const parser = eventName === 'Deposit' ? parseDepositEvent : parseWithdrawalEvent
    const isDeposit = eventName === 'Deposit'

    for (const tokenSymbol of tokenSymbols) {
      const instanceData = Object.entries(tokens[tokenSymbol].instanceAddress)
      for (const [denom, address] of instanceData) {
        const name = `${eventName.toLowerCase()}s_${netId}_${tokenSymbol}_${denom}.json`
        const cachedEvents = readEventCache({ name, directory: EVENTS_PATH, deployedBlock }).events
        // Withdrawal history is always rebuilt from the Graph's first indexed
        // block so holes left by older RPC-based updaters are filled in. Fresh
        // Graph/RPC data is authoritative; cached rows never override metadata.
        const startBlock = getRefreshStartBlock({ isDeposit, cachedEvents, deployedBlock })
        console.log(
          `\n${name}: cached=${cachedEvents.length}, ${
            isDeposit ? 'incremental sync' : 'full history rebuild'
          } from ${startBlock}`
        )

        let graphEvents = []
        if (startBlock <= graphCoverageTo) {
          graphEvents = await fetchGraphBackfill({
            endpoint: graphEndpoint,
            eventName,
            currency: tokenSymbol,
            amount: denom,
            fromBlock: startBlock,
            toBlock: graphCoverageTo,
            onRetry: ({ attempt, waitMs, error }) => {
              console.warn(`Graph retry ${attempt} after ${waitMs}ms: ${error}`)
            },
            onPage: ({ pages, rows, unique }) =>
              console.log(`Graph ${name} page=${pages} rows=${rows} unique=${unique}`)
          })
        }

        const rpcStart = Math.max(startBlock, graphCoverageTo + 1)
        const rpcEvents = await fetchRpcHead({
          web3,
          address,
          eventName,
          fromBlock: rpcStart,
          toBlock: targetBlock,
          parser
        })
        let merged
        if (isDeposit) {
          merged = mergeDeposits(cachedEvents, graphEvents, rpcEvents)
        } else {
          merged = mergeWithdrawals([], graphEvents, rpcEvents)
          const freshNullifiers = new Set(merged.map((event) => normalizeHex(event.nullifierHash)))
          const cachedOnly = cachedEvents.filter(
            (event) => !freshNullifiers.has(normalizeHex(event.nullifierHash))
          )
          if (cachedOnly.length) {
            console.warn(
              `Graph/RPC rebuild omitted ${cachedOnly.length} cached withdrawals; verifying them from on-chain receipts`
            )
          }
          for (const cachedEvent of cachedOnly) {
            const recovered = await recoverCachedWithdrawalFromReceipt({
              web3,
              address,
              event: cachedEvent
            })
            merged.push(recovered)
          }
          merged.sort((a, b) => a.blockNumber - b.blockNumber)
        }

        if (isDeposit) {
          validateDeposits(merged)
          const verified = await validateDepositsOnChain({
            web3,
            address,
            events: merged,
            blockNumber: targetBlock,
            hashFunction
          })
          console.log(
            `Validated ${name}: count=${merged.length}, nextIndex=${verified.nextIndex}, root=${verified.root}`
          )
        } else {
          validateWithdrawals(merged)
          await validateWithdrawalsOnChain({ web3, address, events: merged, blockNumber: targetBlock })
          console.log(
            `Validated ${name}: count=${merged.length}, unique nullifiers and on-chain sample spent`
          )
        }

        const destination = `${OUTPUT_PATH}${name}`
        const written = writeEventCacheAtomically({ filePath: destination, events: merged })
        console.log(
          `Published ${destination} and ${destination}.gz: ${merged.length} events (+${merged.length -
            cachedEvents.length}), ${written.compressedBytes} gzip bytes`
        )
      }
    }
  }
}

/**
 * @param netId ID of the network for which event(s) should be synced.
 * @param tokenOrEvent Optional token or event.
 * @param eventOrToken Optional token or event. Overwrites the former option.
 */
async function start() {
  const [, , , netId, tokenOrEvent, eventOrToken] = process.argv
  if (!enabledChains.includes(netId)) {
    throw new Error(`Supported chain ids ${enabledChains.join(', ')}`)
  }
  const args = { ...parseArg(netId, tokenOrEvent), ...parseArg(netId, eventOrToken) }
  await main(netId, args.token, args.event)
}

start().catch((err) => {
  console.error('Event cache refresh aborted without replacing the validated snapshot:', err.message)
  process.exit(1)
})
