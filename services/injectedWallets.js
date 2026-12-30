export const LEGACY_INJECTED_UUID = 'legacy-injected'
export const LEGACY_INJECTED_RDNS = 'legacy.injected'

const toMetadata = ({ info }) => ({
  uuid: info.uuid,
  name: info.name,
  icon: info.icon,
  rdns: info.rdns
})

/**
 * Client-only registry for EIP-1193 providers.
 *
 * Providers are kept here, outside Vuex. Vuex only receives the serializable
 * EIP-6963 metadata (uuid, name, icon, rdns). A single legacy fallback entry
 * is exposed when no EIP-6963 wallet announces itself.
 */
export function createInjectedWalletRegistry({ win, legacyDelay = 200 } = {}) {
  const records = new Map()
  const listeners = new Set()
  let started = false
  let legacyTimer = null

  const notify = () => {
    const metadata = getMetadata()
    listeners.forEach((listener) => {
      try {
        listener(metadata)
      } catch (err) {
        console.error('Injected wallet listener error', err)
      }
    })
  }

  const isValidDetail = (detail) => {
    const info = detail?.info
    const provider = detail?.provider

    return Boolean(
      info &&
        typeof info.uuid === 'string' &&
        info.uuid &&
        typeof info.name === 'string' &&
        info.name &&
        typeof info.rdns === 'string' &&
        info.rdns &&
        typeof info.icon === 'string' &&
        provider &&
        typeof provider.request === 'function'
    )
  }

  const register = (detail) => {
    if (!isValidDetail(detail)) return null

    const { uuid, name, icon, rdns } = detail.info
    // A real EIP-6963 announcement supersedes the temporary legacy entry.
    records.delete(LEGACY_INJECTED_UUID)
    records.set(uuid, {
      info: Object.freeze({ uuid, name, icon, rdns }),
      provider: detail.provider
    })
    notify()
    return { info: records.get(uuid).info, provider: detail.provider }
  }

  function getMetadata() {
    return Array.from(records.values(), toMetadata)
  }

  const find = ({ uuid, rdns } = {}) => {
    if (uuid && records.has(uuid)) return records.get(uuid)
    if (rdns) {
      const match = Array.from(records.values()).find((entry) => entry.info.rdns === rdns)
      if (match) return match
    }
    return null
  }

  const request = () => {
    if (!win || typeof win.dispatchEvent !== 'function') return
    win.dispatchEvent(new Event('eip6963:requestProvider'))
  }

  const onAnnounce = (event) => {
    register(event?.detail)
  }

  const start = () => {
    if (started || !win || typeof win.addEventListener !== 'function') return api
    started = true
    win.addEventListener('eip6963:announceProvider', onAnnounce)
    request()

    // Wallets without EIP-6963 can only be reached through the legacy injected
    // global. Only expose it when no standards-based provider was announced.
    if (typeof win.setTimeout === 'function') {
      legacyTimer = win.setTimeout(() => {
        legacyTimer = null
        if (records.size === 0 && win.ethereum && typeof win.ethereum.request === 'function') {
          records.set(LEGACY_INJECTED_UUID, {
            info: Object.freeze({
              uuid: LEGACY_INJECTED_UUID,
              name: win.ethereum.isMetaMask ? 'MetaMask' : 'Browser Wallet',
              icon: '',
              rdns: win.ethereum.isMetaMask ? 'io.metamask' : LEGACY_INJECTED_RDNS
            }),
            provider: win.ethereum
          })
          notify()
        }
      }, legacyDelay)
    }
    return api
  }

  const stop = () => {
    if (!started || !win) return
    started = false
    win.removeEventListener('eip6963:announceProvider', onAnnounce)
    if (legacyTimer !== null && typeof win.clearTimeout === 'function') {
      win.clearTimeout(legacyTimer)
      legacyTimer = null
    }
  }

  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  const waitFor = ({ uuid, rdns, timeout = 350 } = {}) =>
    new Promise((resolve) => {
      const existing = find({ uuid, rdns })
      if (existing) {
        resolve(existing)
        return
      }
      if (!started) start()
      else request()

      // requestProvider is synchronous for most extensions; check again before
      // waiting for late announcements.
      const announced = find({ uuid, rdns })
      if (announced) {
        resolve(announced)
        return
      }
      if (!timeout || timeout <= 0) {
        resolve(null)
        return
      }

      let timer = null
      const unsubscribe = subscribe(() => {
        const match = find({ uuid, rdns })
        if (!match) return
        unsubscribe()
        if (timer !== null) clearTimeout(timer)
        resolve(match)
      })
      if (typeof setTimeout === 'function') {
        timer = setTimeout(() => {
          unsubscribe()
          resolve(find({ uuid, rdns }) || null)
        }, timeout)
      }
    })

  const api = {
    start,
    stop,
    request,
    register,
    subscribe,
    find,
    getMetadata,
    waitFor
  }

  return api
}

let registry = null

export function getInjectedWalletRegistry() {
  if (!registry) {
    registry = createInjectedWalletRegistry({
      win: typeof window === 'undefined' ? undefined : window
    })
  }
  return registry
}
