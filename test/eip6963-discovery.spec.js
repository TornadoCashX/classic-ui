import {
  createInjectedWalletRegistry,
  LEGACY_INJECTED_RDNS,
  LEGACY_INJECTED_UUID
} from '@/services/injectedWallets'

class FakeWindow {
  constructor(ethereum) {
    this.ethereum = ethereum
    this.listeners = {}
  }

  addEventListener(type, handler) {
    this.listeners[type] = (this.listeners[type] || []).concat(handler)
  }

  removeEventListener(type, handler) {
    this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler)
  }

  dispatchEvent(event) {
    if (event.type === 'eip6963:requestProvider' && this.onRequest) this.onRequest()
    ;(this.listeners[event.type] || []).forEach((handler) => handler(event))
    return true
  }

  setTimeout(handler, delay) {
    return setTimeout(handler, delay)
  }

  clearTimeout(id) {
    clearTimeout(id)
  }
}

const makeProvider = (name) => ({
  request: jest.fn(),
  on: jest.fn(),
  removeListener: jest.fn(),
  name
})

const makeDetail = (overrides = {}) => {
  const info = {
    uuid: 'uuid-metamask',
    name: 'MetaMask',
    icon: 'data:image/svg+xml;base64,Zm94',
    rdns: 'io.metamask',
    ...overrides
  }
  return { info: { ...info, provider: undefined }, provider: makeProvider(info.name), ...overrides.detail }
}

describe('EIP-6963 injected wallet discovery', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  test('announces providers on request and keeps provider instances out of metadata', () => {
    const win = new FakeWindow()
    const metamask = makeDetail()
    const rabby = makeDetail({ uuid: 'uuid-rabby', name: 'Rabby', rdns: 'io.rabby' })
    let requested = 0
    win.onRequest = () => {
      requested++
      win.dispatchEvent({ type: 'eip6963:announceProvider', detail: metamask })
      win.dispatchEvent({ type: 'eip6963:announceProvider', detail: rabby })
    }
    const registry = createInjectedWalletRegistry({ win })

    registry.start()

    expect(requested).toBe(1)
    expect(registry.getMetadata()).toEqual([
      { uuid: 'uuid-metamask', name: 'MetaMask', icon: metamask.info.icon, rdns: 'io.metamask' },
      { uuid: 'uuid-rabby', name: 'Rabby', icon: rabby.info.icon, rdns: 'io.rabby' }
    ])
    expect(registry.getMetadata().every((wallet) => !('provider' in wallet))).toBe(true)
    expect(registry.find({ uuid: 'uuid-rabby' }).provider).toBe(rabby.provider)
    expect(registry.find({ rdns: 'io.metamask' }).provider).toBe(metamask.provider)
  })

  test('ignores malformed announcements without breaking valid providers', () => {
    const win = new FakeWindow()
    const valid = makeDetail()
    const registry = createInjectedWalletRegistry({ win })
    registry.start()

    win.dispatchEvent({ type: 'eip6963:announceProvider', detail: {} })
    win.dispatchEvent({ type: 'eip6963:announceProvider', detail: { info: {}, provider: {} } })
    win.dispatchEvent({ type: 'eip6963:announceProvider', detail: valid })

    expect(registry.getMetadata()).toHaveLength(1)
    expect(registry.find({ rdns: 'io.metamask' }).provider).toBe(valid.provider)
  })

  test('updates a re-announced uuid in place and notifies subscribers', () => {
    const win = new FakeWindow()
    const registry = createInjectedWalletRegistry({ win })
    const listener = jest.fn()
    registry.subscribe(listener)
    registry.start()
    registry.register(makeDetail())
    registry.register(makeDetail({ name: 'MetaMask Updated' }))

    expect(registry.getMetadata()).toHaveLength(1)
    expect(registry.getMetadata()[0].name).toBe('MetaMask Updated')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  test('exposes the legacy injected global only when EIP-6963 is unavailable', () => {
    jest.useFakeTimers()
    const legacy = makeProvider('Legacy')
    const win = new FakeWindow(legacy)
    const registry = createInjectedWalletRegistry({ win, legacyDelay: 100 })
    registry.start()

    expect(registry.getMetadata()).toEqual([])
    jest.advanceTimersByTime(100)
    expect(registry.getMetadata()).toEqual([
      { uuid: LEGACY_INJECTED_UUID, name: 'Browser Wallet', icon: '', rdns: LEGACY_INJECTED_RDNS }
    ])
    expect(registry.find({ uuid: LEGACY_INJECTED_UUID }).provider).toBe(legacy)
  })

  test('identifies an older injected MetaMask as io.metamask for capability checks', () => {
    jest.useFakeTimers()
    const legacy = makeProvider('MetaMask Legacy')
    legacy.isMetaMask = true
    const win = new FakeWindow(legacy)
    const registry = createInjectedWalletRegistry({ win, legacyDelay: 100 })
    registry.start()
    jest.advanceTimersByTime(100)

    expect(registry.find({ uuid: LEGACY_INJECTED_UUID }).info).toMatchObject({
      name: 'MetaMask',
      rdns: 'io.metamask'
    })
    expect(registry.find({ rdns: 'io.metamask' }).provider).toBe(legacy)
  })

  test('does not duplicate an EIP-6963 wallet through the legacy fallback', () => {
    jest.useFakeTimers()
    const provider = makeProvider('MetaMask')
    const win = new FakeWindow(provider)
    const registry = createInjectedWalletRegistry({ win, legacyDelay: 100 })
    win.onRequest = () => {
      win.dispatchEvent({
        type: 'eip6963:announceProvider',
        detail: { info: { uuid: 'mm', name: 'MetaMask', icon: '', rdns: 'io.metamask' }, provider }
      })
    }
    registry.start()
    jest.advanceTimersByTime(100)

    expect(registry.getMetadata()).toHaveLength(1)
    expect(registry.find({ uuid: LEGACY_INJECTED_UUID })).toBeNull()
  })

  test('waitFor resolves a provider announced after a delayed wallet request', async () => {
    const win = new FakeWindow()
    const provider = makeProvider('Delayed')
    win.onRequest = () => {
      setTimeout(() => {
        win.dispatchEvent({
          type: 'eip6963:announceProvider',
          detail: { info: { uuid: 'delayed', name: 'Delayed', icon: '', rdns: 'io.delayed' }, provider }
        })
      }, 5)
    }
    const registry = createInjectedWalletRegistry({ win })
    registry.start()

    const wallet = await registry.waitFor({ rdns: 'io.delayed', timeout: 100 })

    expect(wallet.provider).toBe(provider)
    expect(wallet.info.uuid).toBe('delayed')
  })

  test('waitFor resolves a synchronous announcement from requestProvider without waiting', async () => {
    const win = new FakeWindow()
    const provider = makeProvider('Synchronous')
    win.onRequest = () => {
      win.dispatchEvent({
        type: 'eip6963:announceProvider',
        detail: { info: { uuid: 'sync', name: 'Synchronous', icon: '', rdns: 'io.sync' }, provider }
      })
    }
    const registry = createInjectedWalletRegistry({ win })
    registry.start()
    win.onRequest = () => {
      win.dispatchEvent({
        type: 'eip6963:announceProvider',
        detail: { info: { uuid: 'second', name: 'Second', icon: '', rdns: 'io.second' }, provider }
      })
    }

    const wallet = await registry.waitFor({ rdns: 'io.second', timeout: 1000 })

    expect(wallet.info.uuid).toBe('second')
    expect(wallet.provider).toBe(provider)
  })

  test('waitFor returns null for a missing saved wallet without selecting a substitute', async () => {
    const win = new FakeWindow()
    const registry = createInjectedWalletRegistry({ win })
    registry.start()
    registry.register(makeDetail())

    const wallet = await registry.waitFor({ rdns: 'io.missing', timeout: 10 })

    expect(wallet).toBeNull()
  })
})
