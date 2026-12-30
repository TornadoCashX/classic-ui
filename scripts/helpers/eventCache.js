import fs from 'fs'
import path from 'path'
import zlib from 'zlib'

export function getRefreshStartBlock({ isDeposit, cachedEvents, deployedBlock }) {
  if (!isDeposit) return deployedBlock
  return cachedEvents.length ? Number(cachedEvents[cachedEvents.length - 1].blockNumber) + 1 : deployedBlock
}

/** Latest valid block regardless of whether a cache is ascending or descending. */
export function getLatestEventBlock(events, fallbackBlock) {
  return (events || []).reduce((latest, event) => {
    const block = Number(event && event.blockNumber)
    return Number.isSafeInteger(block) && block > latest ? block : latest
  }, fallbackBlock)
}

/** Read the canonical compressed snapshot consumed by runtime and tree scripts. */
export function readEventCache({ name, directory, deployedBlock, allowMissing = true }) {
  const filePath = path.join(directory, `${name}.gz`.toLowerCase())
  if (!fs.existsSync(filePath)) {
    if (!allowMissing) throw new Error(`Missing cached event snapshot ${filePath}`)
    // A missing cache is a valid first run for a newly enabled network/pool.
    return { events: [], lastBlock: deployedBlock }
  }

  let events
  try {
    events = JSON.parse(zlib.inflateSync(fs.readFileSync(filePath)).toString('utf8'))
  } catch (err) {
    throw new Error(`Invalid cached event snapshot ${filePath}: ${err.message}`)
  }
  if (!Array.isArray(events)) throw new Error(`Invalid cached event snapshot ${filePath}: expected an array`)
  const lastBlock = events.length ? Number(events[events.length - 1].blockNumber) : deployedBlock
  return { events, lastBlock }
}

/**
 * Publish validated uncompressed JSON and the canonical gzip artifact together.
 * The gzip rename happens last: runtime/tree readers only observe the old
 * snapshot or the complete new snapshot, never a partially written file.
 */
export function writeEventCacheAtomically({ filePath, events }) {
  const directory = path.dirname(filePath)
  fs.mkdirSync(directory, { recursive: true })
  const json = JSON.stringify(events, null, 2) + '\n'
  const payload = Buffer.from(json)
  const compressed = zlib.deflateSync(payload, {
    level: zlib.constants.Z_BEST_COMPRESSION,
    strategy: zlib.constants.Z_FILTERED
  })

  // Verify the exact bytes that will become the canonical runtime artifact.
  const roundTrip = JSON.parse(zlib.inflateSync(compressed).toString('utf8'))
  if (!Array.isArray(roundTrip) || roundTrip.length !== events.length) {
    throw new Error('Compressed event cache failed round-trip validation')
  }

  const suffix = `${process.pid}-${Date.now()}`
  const tempJson = `${filePath}.tmp-${suffix}`
  const tempGzip = `${filePath}.gz.tmp-${suffix}`
  try {
    fs.writeFileSync(tempJson, json)
    fs.writeFileSync(tempGzip, compressed)
    fs.renameSync(tempJson, filePath)
    fs.renameSync(tempGzip, `${filePath}.gz`)
    return { bytes: payload.length, compressedBytes: compressed.length }
  } catch (err) {
    for (const temporary of [tempJson, tempGzip]) {
      try {
        fs.unlinkSync(temporary)
      } catch (cleanupError) {
        // Best-effort cleanup; the original error is more useful.
      }
    }
    throw err
  }
}
