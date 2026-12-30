const path = require('path')
const { archivePath, isRedundantPlainCache } = require('@/scripts/ipfsUpload')

describe('IPFS build path filtering', () => {
  test('uses clean paths relative to dist and skips only duplicate plaintext events and trees', () => {
    const src = path.resolve('./dist')
    const relative = (file) => path.relative(src, path.resolve(file)).replace(/\\/g, '/')
    expect(relative('./dist/events/deposits_1_eth_1.json')).toBe('events/deposits_1_eth_1.json')
    expect(isRedundantPlainCache('events/deposits_1_eth_1.json')).toBe(true)
    expect(isRedundantPlainCache('trees/deposits_1_eth_1_slice1.json')).toBe(true)
    expect(isRedundantPlainCache('events/deposits_1_eth_1.json.gz')).toBe(false)
    expect(isRedundantPlainCache('trees/deposits_1_eth_1_bloom.json.gz')).toBe(false)
    expect(isRedundantPlainCache('_nuxt/manifest.json')).toBe(false)
    expect(isRedundantPlainCache('events/readme.txt')).toBe(false)
  })

  test('wraps every upload under one archive root so Pinata treats it as a single directory', () => {
    expect(archivePath('index.html')).toBe('classic-ui/index.html')
    expect(archivePath('events/deposits_1_eth_1.json.gz')).toBe('classic-ui/events/deposits_1_eth_1.json.gz')
  })
})
