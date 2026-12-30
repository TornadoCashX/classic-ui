import 'dotenv/config'

import { uniqBy } from 'lodash'

import networkConfig, { enabledChains } from '../networkConfig'
import ABI from '../abis/TornadoProxy.abi.json'

import { getPastEvents } from './helpers'
import { getLatestEventBlock, readEventCache, writeEventCacheAtomically } from './helpers/eventCache'

const EVENTS_PATH = './static/events/'
const OUTPUT_PATH = process.env.UPDATE_EVENTS_OUTPUT_DIR || EVENTS_PATH

async function saveEncryptedNote(netId) {
  const {
    constants,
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
  const latestCachedBlock = getLatestEventBlock(cachedEvents.events, constants.ENCRYPTED_NOTES_BLOCK)
  const encryptedEvents = await getPastEvents({
    netId,
    type: 'EncryptedNote',
    events: [],
    fromBlock: latestCachedBlock + 1,
    contractAttrs: [ABI, contractAddress]
  })

  console.log('Encrypted note', netId, encryptedEvents.length)
  const parsed = encryptedEvents.reduce((acc, curr) => {
    if (curr.returnValues.encryptedNote) {
      const blockNumber = Number(curr.blockNumber)
      const txHash = curr.transactionHash
      if (
        !Number.isSafeInteger(blockNumber) ||
        blockNumber < 0 ||
        !/^0x[0-9a-fA-F]{64}$/.test(txHash || '')
      ) {
        throw new Error('EncryptedNote event has invalid blockNumber or transaction hash')
      }
      acc.push({
        txHash,
        blockNumber,
        encryptedNote: curr.returnValues.encryptedNote
      })
    }
    return acc
  }, [])

  const freshEvents = uniqBy(cachedEvents.events.concat(parsed), 'encryptedNote').sort(
    (a, b) => b.blockNumber - a.blockNumber
  )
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
