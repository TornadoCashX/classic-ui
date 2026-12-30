import { uniqBy } from 'lodash'

import networkConfig, { enabledChains } from '../networkConfig'

import { readEventCache } from './helpers/eventCache'

const EVENTS_PATH = './static/events/'
const EVENTS = ['Deposit', 'Withdrawal']

function updateEncrypted(netId) {
  const config = networkConfig[`netId${netId}`]
  const name = `encrypted_notes_${netId}.json`
  const cachedEvents = readEventCache({
    name,
    directory: EVENTS_PATH,
    deployedBlock: (config.constants && config.constants.ENCRYPTED_NOTES_BLOCK) || config.deployedBlock,
    allowMissing: false
  }).events
  const unique = uniqBy(cachedEvents, 'encryptedNote')
  if (unique.length !== cachedEvents.length) {
    throw new Error(`Encrypted-note cache ${name}.gz contains duplicate entries`)
  }
  console.log('cachedEncryptedNotes', unique.length, netId)
}

function updateCommon(netId) {
  const { tokens } = networkConfig[`netId${netId}`]
  const failures = []

  for (const type of EVENTS) {
    for (const [tokenName, tokenInfo] of Object.entries(tokens)) {
      console.log(`${tokenInfo.symbol}: ${Object.keys(tokenInfo.instanceAddress)}`)
      for (const instance of Object.keys(tokenInfo.instanceAddress)) {
        console.warn('instance', instance)

        const filename = `${type.toLowerCase()}s_${netId}_${tokenName}_${instance}.json`

        try {
          // Read the canonical compressed artifact directly. loadCachedEvents
          // swallows missing/corrupt files as an empty cache, which is not a
          // valid release validation result.
          const cachedEvents = readEventCache({
            name: filename,
            directory: EVENTS_PATH,
            deployedBlock: networkConfig[`netId${netId}`].deployedBlock,
            allowMissing: false
          })
          testCommon(type, cachedEvents.events)
        } catch (err) {
          console.error(err.message)
          failures.push(`${filename}: ${err.message}`)
        }
      }
    }
  }
  if (failures.length) throw new Error(`Event cache validation failed:\n${failures.join('\n')}`)
}

function testCommon(type, cachedEvents) {
  console.log('cachedEvents', cachedEvents.length, type)
  let events = cachedEvents

  if (type === 'Withdrawal') {
    events = uniqBy(cachedEvents, 'nullifierHash')
  } else if (type === 'Deposit') {
    events = cachedEvents.filter((e, index) => Number(e.leafIndex) === index)
  }

  if (events.length !== cachedEvents.length) {
    console.error('events.length', events.length)
    console.error('cachedEvents.length', cachedEvents.length)
    throw new Error(`Duplicates were detected (${events.length - cachedEvents.length})`)
  }
}

async function main() {
  for (let i = 0; i < enabledChains.length; i++) {
    const netId = enabledChains[i]

    updateEncrypted(netId)

    await updateCommon(netId)
  }
}

main().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
