import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import {
  getLatestEventBlock,
  getRefreshStartBlock,
  readEventCache,
  writeEventCacheAtomically
} from '@/scripts/helpers/eventCache'

describe('canonical compressed event cache output', () => {
  let directory
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classic-ui-event-cache-'))
  })
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true })
  })

  const events = [
    { blockNumber: 100, leafIndex: 0, commitment: '0xa' },
    { blockNumber: 105, leafIndex: 1, commitment: '0xb' }
  ]

  test('a missing gzip cache starts from the deployment block instead of throwing', () => {
    expect(readEventCache({ name: 'withdrawals_1_eth_0.1.json', directory, deployedBlock: 50 })).toEqual({
      events: [],
      lastBlock: 50
    })
    expect(() =>
      readEventCache({
        name: 'withdrawals_1_eth_0.1.json',
        directory,
        deployedBlock: 50,
        allowMissing: false
      })
    ).toThrow('Missing cached event snapshot')
  })

  test('corrupt or non-array compressed caches abort instead of being treated as empty', () => {
    const name = 'deposits_1_eth_0.1.json'
    fs.writeFileSync(path.join(directory, `${name}.gz`), Buffer.from('not gzip'))
    expect(() => readEventCache({ name, directory, deployedBlock: 50 })).toThrow(
      'Invalid cached event snapshot'
    )
    fs.writeFileSync(path.join(directory, `${name}.gz`), zlib.deflateSync(Buffer.from('{}')))
    expect(() => readEventCache({ name, directory, deployedBlock: 50 })).toThrow('expected an array')
  })

  test('publishes both plain JSON and the canonical gzip consumed by runtime and tree scripts', () => {
    const filePath = path.join(directory, 'deposits_1_eth_0.1.json')
    const written = writeEventCacheAtomically({ filePath, events })
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual(events)
    const canonical = path.join(directory, 'deposits_1_eth_0.1.json.gz')
    expect(JSON.parse(zlib.inflateSync(fs.readFileSync(canonical)).toString('utf8'))).toEqual(events)
    expect(written.compressedBytes).toBeGreaterThan(0)
    expect(fs.readdirSync(directory).sort()).toEqual([
      'deposits_1_eth_0.1.json',
      'deposits_1_eth_0.1.json.gz'
    ])
  })

  test('deposits continue from their cached tail while withdrawals always rebuild full history', () => {
    expect(getRefreshStartBlock({ isDeposit: true, cachedEvents: events, deployedBlock: 50 })).toBe(106)
    expect(getRefreshStartBlock({ isDeposit: true, cachedEvents: [], deployedBlock: 50 })).toBe(50)
    expect(getRefreshStartBlock({ isDeposit: false, cachedEvents: events, deployedBlock: 50 })).toBe(50)
  })

  test('newest-first encrypted-note caches resume from their maximum block, not their last array entry', () => {
    const newestFirst = [
      { blockNumber: 200, encryptedNote: '0xcc' },
      { blockNumber: 100, encryptedNote: '0xaa' }
    ]
    expect(getLatestEventBlock(newestFirst, 50)).toBe(200)
    expect(getLatestEventBlock([], 50)).toBe(50)
    expect(getLatestEventBlock([{ blockNumber: 'invalid' }], 50)).toBe(50)
  })

  test('reads the newly published canonical gzip with tail metadata', () => {
    const filePath = path.join(directory, 'deposits_1_eth_0.1.json')
    writeEventCacheAtomically({ filePath, events })
    expect(readEventCache({ name: 'deposits_1_eth_0.1.json', directory, deployedBlock: 50 })).toEqual({
      events,
      lastBlock: 105
    })
  })
})
