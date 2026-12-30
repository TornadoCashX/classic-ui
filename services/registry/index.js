import namehash from 'eth-ens-namehash'
import { BigNumber as BN } from 'bignumber.js'
import { toChecksumAddress, isAddress } from 'web3-utils'

// Reuse the unified graph service
import { graph } from '@/services'
import networkConfig from '@/networkConfig'
import { REGISTRY_DEPLOYED_BLOCK } from '@/constants'
import { sleep } from '@/utils'

import AggregatorABI from '@/abis/Aggregator.abi.json'
import RelayerRegistryABI from '@/abis/RelayerRegistry.abi.json'

const MIN_STAKE_BALANCE = '0X1B1AE4D6E2EF500000' // 500 TORN
const MAX_RECORDS_LEN = 20

// Number of recent blocks to query via RPC to cover subgraph indexing lag (~40 mins)
const SAFE_WINDOW_BLOCKS = 200

// ---------- Multicall3 (Supports allowFailure for batch resilience) ----------
const MULTICALL3_ADDRESS = '0xcA11bde05977b3631167028862bE2a173976CA11'
const MULTICALL3_ABI = [
  {
    inputs: [
      {
        components: [
          { internalType: 'address', name: 'target', type: 'address' },
          { internalType: 'bool', name: 'allowFailure', type: 'bool' },
          { internalType: 'bytes', name: 'callData', type: 'bytes' }
        ],
        internalType: 'struct Multicall3.Call3[]',
        name: 'calls',
        type: 'tuple[]'
      }
    ],
    name: 'aggregate3',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'success', type: 'bool' },
          { internalType: 'bytes', name: 'returnData', type: 'bytes' }
        ],
        internalType: 'struct Multicall3.Result[]',
        name: 'returnData',
        type: 'tuple[]'
      }
    ],
    stateMutability: 'payable',
    type: 'function'
  }
]

// Pre-fetch the exact ABI outputs for `relayersData` to preserve field names during decoding
const RELAYERS_DATA_ABI = AggregatorABI.find(
  (item) => item.type === 'function' && item.name === 'relayersData'
)

// The contract expects a fixed-size array `string[20]`. Pad with empty strings if needed.
const subdomains = Object.values(networkConfig).map(({ ensSubdomainKey }) => ensSubdomainKey)
while (subdomains.length < 20) subdomains.push('')

const validRelayersCache = new Map()
const pendingRelayerValidations = new Map()
const VALID_RELAYERS_TTL_MS = 60 * 1000 // 1-minute cache
// Keep Multicall3 payloads small enough for restrictive public RPCs.
const VALIDATION_CHUNK_SIZE = 20
// Sentio and several other public RPCs reject eth_call gas above 10M.
const VALIDATION_GAS_LIMIT = 10000000
// Errors that describe a node-wide transport/rate-limit failure. Splitting a
// failed aggregate into 2n-1 single calls cannot fix these and would amplify
// traffic or stall relayer discovery.
const RPC_UNAVAILABLE_ERROR = /rate.?limit|too many requests|status code 429|\b429\b|timeout|timed out|connection (?:not open|refused|reset|error)|econn|enotfound|eai_again|socket hang up|network\s*error|failed to fetch|fetch failed|bad gateway|service unavailable|temporarily unavailable|gateway timeout|invalid json rpc response|header not found|missing trie node/i

class RelayerRegister {
  constructor(provider) {
    this.provider = provider
    this.$indexedDB = window.$nuxt.$indexedDB(1)

    const { registryContract, aggregatorContract } = networkConfig.netId1
    this.aggregatorAddress = aggregatorContract

    this.aggregator = new this.provider.Contract(AggregatorABI, aggregatorContract)
    this.relayerRegistry = new this.provider.Contract(RelayerRegistryABI, registryContract)
    this.multicall3 = new this.provider.Contract(MULTICALL3_ABI, MULTICALL3_ADDRESS)
  }

  // ============================================================
  // 1) Fetch the latest relayers via RPC
  // ============================================================
  fetchEvents = ({ fromBlock, toBlock }, shouldRetry = false) => {
    return new Promise((resolve) => {
      if (fromBlock > toBlock) return resolve(undefined)
      this.relayerRegistry
        .getPastEvents('RelayerRegistered', { fromBlock, toBlock })
        .then((events) => resolve(events))
        .catch(() => {
          if (shouldRetry) {
            sleep(500).then(() =>
              this.fetchEvents({ fromBlock, toBlock })
                .then((events) => resolve(events))
                .catch(() => resolve(undefined))
            )
          } else {
            resolve(undefined)
          }
        })
    })
  }

  fetchLatestEventsViaRPC = async (safeBlock, currentBlock) => {
    if (currentBlock <= safeBlock) return []
    const events = await this.fetchEvents({ fromBlock: safeBlock + 1, toBlock: currentBlock }, true)
    if (!events) return []
    return events.map((e) => ({
      ensName: e.returnValues.ensName,
      relayerAddress: isAddress(e.returnValues.relayerAddress)
        ? toChecksumAddress(e.returnValues.relayerAddress)
        : e.returnValues.relayerAddress
    }))
  }

  // ============================================================
  // 2) Hybrid fetching logic: Subgraph for history + RPC for latest
  // ============================================================
  fetchRelayers = async () => {
    const currentBlock = await this.provider.getBlockNumber()
    const safeBlock = Math.max(REGISTRY_DEPLOYED_BLOCK[1], currentBlock - SAFE_WINDOW_BLOCKS)

    // Historical data: rely on the unified GraphQL service
    let historical = []
    try {
      const { events } = await graph.getAllRegisters(REGISTRY_DEPLOYED_BLOCK[1])
      historical = (events || []).map((el) => ({
        ensName: el.ensName,
        relayerAddress: isAddress(el.address) ? toChecksumAddress(el.address) : el.address
      }))
    } catch (err) {
      console.error('[fetchRelayers] graph service failed:', err)
    }

    // Latest data: fetch recent blocks via RPC
    let latest = []
    try {
      latest = await this.fetchLatestEventsViaRPC(safeBlock, currentBlock)
    } catch (err) {
      console.error('[fetchRelayers] RPC latest window failed:', err)
    }

    let allRelayers = this.deduplicateRelayers([...historical, ...latest])

    // Fallback to IndexedDB if both sources fail
    if (!allRelayers.length) {
      try {
        const cached = await this.$indexedDB.getAll({ storeName: 'register_events' })
        if (cached && cached.length) allRelayers = this.deduplicateRelayers(cached)
      } catch (err) {
        console.error('[fetchRelayers] IndexedDB fallback failed:', err.message)
      }
    }

    await this.saveEvents({ storeName: 'register_events', lastSyncBlock: currentBlock, events: allRelayers })
    return allRelayers
  }

  // ============================================================
  // 3) Utility methods
  // ============================================================
  deduplicateRelayers = (list) => {
    const map = new Map()
    for (const item of list) {
      if (!item || !item.ensName) continue
      const key = item.ensName.toLowerCase()
      if (!map.has(key) || (item.relayerAddress && isAddress(item.relayerAddress))) {
        map.set(key, item)
      }
    }
    return Array.from(map.values())
  }

  saveEvents = async ({ events, lastSyncBlock, storeName }) => {
    try {
      if (this.$indexedDB.isBlocked) return
      await this.$indexedDB.putItem({
        data: { blockNumber: lastSyncBlock, name: storeName },
        storeName: 'lastEvents'
      })
      if (events && events.length) {
        this.$indexedDB.createMultipleTransactions({ data: events, storeName })
      }
    } catch (err) {
      console.error(`saveEvents error: ${err.message}`)
    }
  }

  // ============================================================
  // 4) Validation logic (Max speed via Multicall3)
  // ============================================================
  filterRelayer = (acc, curr, ensSubdomainKey, relayer) => {
    const subdomainIndex = subdomains.indexOf(ensSubdomainKey)
    const records = Array.isArray(curr?.records) ? curr.records : []

    if (subdomainIndex < 0 || subdomainIndex >= MAX_RECORDS_LEN) return acc

    const mainnetSubdomain = records[0] || ''
    const hostname = records[subdomainIndex] || ''
    const isHostWithProtocol = typeof hostname === 'string' && hostname.includes('http')

    const isOwner =
      Boolean(relayer?.relayerAddress) &&
      Boolean(curr?.owner) &&
      relayer.relayerAddress.toLowerCase() === curr.owner.toLowerCase()
    const hasMinBalance = curr?.balance ? new BN(curr.balance).gte(MIN_STAKE_BALANCE) : false

    if (
      hostname &&
      isOwner &&
      mainnetSubdomain &&
      curr.isRegistered &&
      hasMinBalance &&
      !isHostWithProtocol
    ) {
      acc.push({
        hostname,
        ensName: relayer.ensName,
        stakeBalance: curr.balance,
        relayerAddress: relayer.relayerAddress
      })
    } else {
      console.warn(`${relayer.ensName} invalid:`, {
        isOwner,
        hasTXT: Boolean(hostname),
        hasMinBalance,
        isRegistered: Boolean(curr?.isRegistered),
        isHostWithoutProtocol: !isHostWithProtocol,
        isMainnetSubdomain: Boolean(mainnetSubdomain)
      })
    }
    return acc
  }

  // A restrictive RPC can reject a whole aggregate3 call as too large.
  // Halve failed batches until they fit instead of dropping every relayer in
  // the original chunk. Return completeness so partial results are not cached.
  callMulticallChunk = async (chunkCalls) => {
    try {
      const results = await this.multicall3.methods.aggregate3(chunkCalls).call({ gas: VALIDATION_GAS_LIMIT })
      return { results, complete: true }
    } catch (err) {
      const message = String((err && err.message) || err)
      if (RPC_UNAVAILABLE_ERROR.test(message)) {
        console.error(`Multicall3 RPC unavailable: ${message}`)
        return {
          results: new Array(chunkCalls.length).fill(null),
          complete: false,
          fatal: true
        }
      }
      if (chunkCalls.length === 1) {
        console.error(`Multicall3 single relayer call failed: ${message}`)
        return { results: [null], complete: false }
      }

      console.warn(`Multicall3 batch of ${chunkCalls.length} failed (${message}), splitting...`)
      const mid = Math.ceil(chunkCalls.length / 2)
      const left = await this.callMulticallChunk(chunkCalls.slice(0, mid))
      if (left.fatal) {
        return {
          results: [...left.results, ...new Array(chunkCalls.length - mid).fill(null)],
          complete: false,
          fatal: true
        }
      }
      // A rejected aggregate may contain one unavailable relayer rather than
      // a dead RPC. Always probe the right siblings and later chunks so a
      // poison entry at the start or middle cannot hide healthy relayers.
      const right = await this.callMulticallChunk(chunkCalls.slice(mid))
      return {
        results: [...left.results, ...right.results],
        complete: left.complete && right.complete,
        fatal: Boolean(right.fatal)
      }
    }
  }

  validateRelayers = async (relayers, ensSubdomainKey, cacheKey) => {
    const relayerNameHashes = relayers.map((r) => namehash.hash(r.ensName))
    const allRelayersData = new Array(relayerNameHashes.length).fill(null)

    // Prepare Multicall3 payload. `allowFailure: true` prevents a single bad relayer from reverting the whole batch.
    const calls = relayerNameHashes.map((hash) => ({
      target: this.aggregatorAddress,
      allowFailure: true,
      callData: this.aggregator.methods.relayersData([hash], subdomains).encodeABI()
    }))

    let allComplete = true
    for (let i = 0; i < calls.length; i += VALIDATION_CHUNK_SIZE) {
      const chunkCalls = calls.slice(i, i + VALIDATION_CHUNK_SIZE)
      const { results: multicallResults, complete, fatal } = await this.callMulticallChunk(chunkCalls)
      if (!complete) allComplete = false

      multicallResults.forEach((entry, idx) => {
        const globalIndex = i + idx
        if (!entry) return

        if (entry.success && entry.returnData && entry.returnData !== '0x') {
          try {
            // CRITICAL: Use `decodeParameters` with the full ABI to preserve nested struct field names.
            const decodedResult = this.provider.abi.decodeParameters(
              RELAYERS_DATA_ABI.outputs,
              entry.returnData
            )

            if (decodedResult && decodedResult[0] && decodedResult[0].length > 0) {
              allRelayersData[globalIndex] = decodedResult[0][0]
            }
          } catch (err) {
            console.warn(`Decode failed for ${relayers[globalIndex].ensName}:`, err.message)
          }
        } else {
          // Captured by `allowFailure` (e.g., invalid ENS or reverted call)
          console.warn(`Relayer call failed (allowFailure): ${relayers[globalIndex].ensName}`)
        }
      })

      if (fatal) {
        console.error('Relayer validation aborted: RPC transport is unavailable')
        break
      }
    }

    const validRelayers = allRelayersData.reduce((acc, curr, index) => {
      if (!curr) return acc
      return this.filterRelayer(acc, curr, ensSubdomainKey, relayers[index])
    }, [])

    if (allComplete) {
      validRelayersCache.set(cacheKey, { data: validRelayers, timestamp: Date.now() })
    } else {
      console.warn('Relayer validation was incomplete; partial result is not cached')
    }
    return validRelayers
  }

  getValidRelayers = async (relayers, ensSubdomainKey) => {
    if (!relayers || !relayers.length) return []

    // Relayer count alone is not an identity: a replacement relayer can leave
    // the length unchanged, so bind the cache to the actual name/address list.
    const identities = relayers
      .map(
        (relayer) =>
          `${String(relayer.ensName).toLowerCase()}:${String(relayer.relayerAddress || '').toLowerCase()}`
      )
      .join('|')
    const cacheKey = `${ensSubdomainKey}_${identities}`
    const cached = validRelayersCache.get(cacheKey)
    if (cached && Date.now() - cached.timestamp < VALID_RELAYERS_TTL_MS) {
      return cached.data.map((relayer) => ({ ...relayer }))
    }

    // Repeated tab clicks or network changes must not multiply the RPC calls.
    const pending = pendingRelayerValidations.get(cacheKey)
    if (pending) return pending

    const validation = this.validateRelayers(relayers, ensSubdomainKey, cacheKey)
    pendingRelayerValidations.set(cacheKey, validation)
    try {
      return await validation
    } finally {
      if (pendingRelayerValidations.get(cacheKey) === validation) {
        pendingRelayerValidations.delete(cacheKey)
      }
    }
  }

  getRelayers = async (ensSubdomainKey) => {
    const relayers = await this.fetchRelayers()
    const validRelayers = await this.getValidRelayers(relayers, ensSubdomainKey)
    return validRelayers
  }
}

export const relayerRegisterService = (provider) => new RelayerRegister(provider.eth)
