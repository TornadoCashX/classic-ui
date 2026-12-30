// Pin the generated static site to IPFS through Pinata.
// Supports PINATA_JWT (preferred) or the legacy PINATA_API_KEY/SECRET pair.
require('dotenv').config()
const fs = require('fs')
const path = require('path')
const axios = require('axios')
const FormData = require('form-data')
const recursive = require('recursive-fs')

const MAX_PINS = 5
const ARCHIVE_ROOT = 'classic-ui'
const baseUrl = 'https://api.pinata.cloud'
const src = process.argv[2] || './dist'
const jwt = process.env.PINATA_JWT
const apiKey = process.env.PINATA_API_KEY
const secretKey = process.env.PINATA_SECRET_API_KEY
const headers = jwt
  ? { Authorization: `Bearer ${jwt}` }
  : { pinata_api_key: apiKey, pinata_secret_api_key: secretKey }

function hasCredentials() {
  return Boolean(jwt || (apiKey && secretKey))
}

// Runtime reads .json.gz only. Nuxt copies the generator's plain JSON caches
// into dist too, but uploading those duplicates adds hundreds of MiB without
// changing what the site serves. Keep every other file.
function isRedundantPlainCache(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return /^(events|trees)\/.+\.json$/.test(normalized)
}

// Pinata rejects a multipart upload containing several top-level files and
// directories. Giving every entry one common root makes it a single directory
// upload, which Pinata strips from the resulting site CID.
function archivePath(relativePath) {
  return `${ARCHIVE_ROOT}/${relativePath}`
}

async function removeOldPins() {
  if (process.env.PINATA_PRUNE_OLD_PINS !== 'true') return

  const maxPins = MAX_PINS - 1
  const res = await axios.get(`${baseUrl}/data/pinList?pageOffset=${maxPins}&status=pinned`, { headers })
  const { count, rows } = res.data
  if (count && count > maxPins) {
    for (const { ipfs_pin_hash: ipfsPinHash } of rows) {
      await axios.delete(`${baseUrl}/pinning/unpin/${ipfsPinHash}`, { headers })
      console.log(`Successfully removed old pin: ${ipfsPinHash}`)
    }
  }
}

async function pinBuild() {
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    throw new Error(`Build directory not found: ${src}`)
  }
  const { files } = await recursive.readdirr(src)
  const relativePath = (file) => path.relative(path.resolve(src), path.resolve(file)).replace(/\\/g, '/')
  const uploadFiles = files.filter((file) => !isRedundantPlainCache(relativePath(file)))
  const skipped = files.length - uploadFiles.length
  const data = new FormData()
  let totalBytes = 0
  uploadFiles.forEach((file) => {
    totalBytes += fs.statSync(file).size
    data.append('file', fs.createReadStream(file), {
      filepath: archivePath(relativePath(file))
    })
  })
  data.append('pinataOptions', JSON.stringify({ cidVersion: 1 }))
  console.log(
    `Uploading ${uploadFiles.length} files (${(totalBytes / 1048576).toFixed(
      1
    )} MiB); skipped ${skipped} redundant plain JSON caches.`
  )

  const res = await axios.post(`${baseUrl}/pinning/pinFileToIPFS`, data, {
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    headers: {
      ...headers,
      'Content-Type': `multipart/form-data; boundary=${data._boundary}`
    }
  })
  const ipfsHash = res.data && res.data.IpfsHash
  if (!ipfsHash || !/^(Qm[1-9A-HJ-NP-Za-km-z]+|bafy[a-z2-7]+)$/.test(ipfsHash)) {
    throw new Error(`Pinata returned no valid IPFS hash: ${JSON.stringify(res.data).slice(0, 300)}`)
  }
  return ipfsHash
}

async function main() {
  if (!hasCredentials()) {
    throw new Error('Set PINATA_JWT or both PINATA_API_KEY and PINATA_SECRET_API_KEY in .env first')
  }
  console.log('Make sure you have the latest build. Run `yarn generate:lts` if necessary.')
  const ipfsHash = await pinBuild()
  console.log(`Your site is ready! IPFS hash: ${ipfsHash}`)
  console.log(`::set-output name=ipfs_hash::${ipfsHash}`)
  console.log(`https://gateway.pinata.cloud/ipfs/${ipfsHash}`)
  console.log(`https://ipfs.io/ipfs/${ipfsHash}`)
  await removeOldPins()
}

if (require.main === module) {
  main().catch((e) => {
    // Never print an Axios request object: it contains authentication headers.
    const status = e && e.response && e.response.status
    const detail = e && e.response && e.response.data
    console.error(
      'IPFS upload failed:',
      status || '',
      (detail && (detail.error || detail.message)) || (e && e.message) || 'unknown error'
    )
    process.exit(1)
  })
}

module.exports = { isRedundantPlainCache, archivePath, hasCredentials, src, baseUrl }
