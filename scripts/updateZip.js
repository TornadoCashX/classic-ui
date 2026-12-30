import fs from 'fs'
import zlib from 'zlib'
import { uniqBy } from 'lodash'

import networkConfig, { releaseChains } from '../networkConfig'

import { readEventCache } from './helpers/eventCache'

const EVENTS_PATH = './static/events/'
const TREES_PATH = './static/trees/'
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

function validateTrees(netId) {
  const { tokens, nativeCurrency } = networkConfig[`netId${netId}`]
  const contracts = tokens[nativeCurrency].instanceAddress
  for (const instance of Object.keys(contracts)) {
    const base = `deposits_${netId}_${nativeCurrency}_${instance}`
    const deposits = readEventCache({
      name: `${base}.json`,
      directory: EVENTS_PATH,
      deployedBlock: networkConfig[`netId${netId}`].deployedBlock,
      allowMissing: false
    }).events
    for (const suffix of ['bloom', 'slice1', 'slice2', 'slice3', 'slice4']) {
      const artifact = `${base}_${suffix}.json.gz`
      const filePath = `${TREES_PATH}${artifact}`
      if (!fs.existsSync(filePath)) {
        // The library emits only non-empty slices. Bloom is present even for an
        // empty pool; slice1+ are optional when that particular slice is empty.
        if ((suffix === 'bloom' || suffix === 'slice1') && deposits.length > 0) {
          throw new Error(`Missing tree artifact ${artifact}`)
        }
        if (suffix === 'bloom') throw new Error(`Missing tree artifact ${artifact}`)
        continue
      }
      let data
      try {
        data = zlib.inflateSync(fs.readFileSync(filePath))
      } catch (err) {
        throw new Error(`Invalid tree gzip ${artifact}: ${err.message}`)
      }
      if (suffix !== 'bloom') {
        let parsed
        try {
          parsed = JSON.parse(data.toString('utf8'))
        } catch (err) {
          throw new Error(`Invalid tree slice JSON ${artifact}: ${err.message}`)
        }
        if (!parsed || !Array.isArray(parsed.elements || parsed)) {
          throw new Error(`Invalid tree slice structure ${artifact}`)
        }
      } else if (!data.length) {
        throw new Error(`Empty bloom artifact ${artifact}`)
      }
    }
  }
}

async function main() {
  for (let i = 0; i < releaseChains.length; i++) {
    const netId = releaseChains[i]

    updateEncrypted(netId)

    await updateCommon(netId)
    validateTrees(netId)
  }
}

main().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
