import 'dotenv/config'

import Web3 from 'web3'
import { uniqBy } from 'lodash'

import networkConfig, { enabledChains } from '../networkConfig'
import ABI from '../abis/TornadoProxy.abi.json'

import { getPastEvents } from './helpers'
import { getLatestEventBlock, readEventCache, writeEventCacheAtomically } from './helpers/eventCache'
import { fetchGraphBackfill, getGraphBlock, getGraphEndpoint } from './helpers/graphBackfill'

const EVENTS_PATH = './static/events/'
const OUTPUT_PATH = process.env.UPDATE_EVENTS_OUTPUT_DIR || EVENTS_PATH
const RPC_TAIL_BLOCKS = Number(process.env.UPDATE_RPC_TAIL_BLOCKS || 10)

function validateRows(rows) {
  return rows.map((row) => {
    const blockNumber = Number(row.blockNumber)
    const txHash = row.txHash
    if (
      !Number.isSafeInteger(blockNumber) ||
      blockNumber < 0 ||
      !/^0x[0-9a-fA-F]{64}$/.test(txHash || '') ||
      typeof row.encryptedNote !== 'string' ||
      !row.encryptedNote
    ) {
      throw new Error('EncryptedNote event has invalid blockNumber, transaction hash or ciphertext')
    }
    return { txHash, blockNumber, encryptedNote: row.encryptedNote }
  })
}

async function saveEncryptedNote(netId) {
  const {
    constants,
    rpcUrls,
    'tornado-proxy.contract.tornadocash.eth': tornadoProxy,
    'tornado-router.contract.tornadocash.eth': tornadoRouter,
    'tornado-proxy-light.contract.tornadocash.eth': lightProxy
  } = networkConfig[`netId${netId}`]

  const contractAddress = tornadoRouter || tornadoProxy || lightProxy
  if (!contractAddress) throw new Error(`No Tornado proxy/router configured for chain ${netId}`)
  const name = `encrypted_notes_${netId}.json`
  const cachedEvents = readEventCache({
    name,
    directory: EVENTS_PATH,
    deployedBlock: constants.ENCRYPTED_NOTES_BLOCK
  })

  console.log('cachedEvents', cachedEvents.events.length)
  // Encrypted notes are stored newest-first, so find the maximum block rather
  // than assuming the last array entry is the latest one.
  const latestCachedBlock = getLatestEventBlock(cachedEvents.events, constants.ENCRYPTED_NOTES_BLOCK - 1)
  const startBlock = latestCachedBlock + 1
  const rpcUrl = process.env.UPDATE_RPC_URL || process.env.CUSTOM_RPC_URL || Object.values(rpcUrls)[0].url
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl))
  const latestBlock = await web3.eth.getBlockNumber()
  const targetBlock = latestBlock - 3
  const graphEndpoint = getGraphEndpoint(netId)
  const graphMetaBlock = await getGraphBlock({ endpoint: graphEndpoint })
  const graphCoverageTo = Math.min(graphMetaBlock - RPC_TAIL_BLOCKS, targetBlock)
  console.log(
    `EncryptedNote ${name}: target=${targetBlock}; Graph indexed=${graphMetaBlock}; Graph coverage=${graphCoverageTo}; resume from=${startBlock}`
  )

  let graphEvents = []
  if (startBlock <= graphCoverageTo) {
    graphEvents = await fetchGraphBackfill({
      endpoint: graphEndpoint,
      eventName: 'EncryptedNote',
      currency: '',
      amount: '',
      fromBlock: startBlock,
      toBlock: graphCoverageTo,
      onRetry: ({ attempt, waitMs, error }) => {
        console.warn(`Graph encrypted-note retry ${attempt} after ${waitMs}ms: ${error}`)
      },
      onPage: ({ pages, rows, unique }) => {
        if (pages % 10 === 0)
          console.log(`Graph encrypted_notes_${netId} page=${pages} rows=${rows} unique=${unique}`)
      }
    })
  }
  const graphValidated = validateRows(graphEvents)

  const rpcStart = Math.max(startBlock, graphCoverageTo + 1)
  let rpcValidated = []
  if (rpcStart <= targetBlock) {
    const rawRpcEvents = await getPastEvents({
      netId,
      type: 'EncryptedNote',
      events: [],
      fromBlock: rpcStart,
      toBlock: targetBlock,
      contractAttrs: [ABI, contractAddress]
    })
    rpcValidated = validateRows(
      rawRpcEvents
        .filter((event) => event.returnValues.encryptedNote)
        .map((event) => ({
          txHash: event.transactionHash,
          blockNumber: Number(event.blockNumber),
          encryptedNote: event.returnValues.encryptedNote
        }))
    )
  }

  const freshEvents = uniqBy(cachedEvents.events.concat(graphValidated, rpcValidated), 'encryptedNote').sort(
    (a, b) => b.blockNumber - a.blockNumber
  )
  console.log(`EncryptedNote ${name}: Graph=${graphValidated.length}, RPC tail=${rpcValidated.length}`)
  const written = writeEventCacheAtomically({ filePath: `${OUTPUT_PATH}${name}`, events: freshEvents })
  console.log(
    `Published ${name} and ${name}.gz: ${freshEvents.length} events, ${written.compressedBytes} gzip bytes`
  )
}

async function main() {
  const [, , , chain] = process.argv
  if (!enabledChains.includes(chain)) {
    throw new Error(`Supported chain ids ${enabledChains.join(', ')}`)
  }
  await saveEncryptedNote(chain)
}

main().catch((err) => {
  console.error('Encrypted-note refresh aborted without replacing the canonical cache:', err.message)
  process.exit(1)
})
