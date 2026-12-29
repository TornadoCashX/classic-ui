import { getInjectedWalletRegistry } from '@/services/injectedWallets'

export default ({ store }) => {
  if (!process.client) return

  const registry = getInjectedWalletRegistry()
  const syncMetadata = (wallets) => {
    store.commit('metamask/SET_DISCOVERED_WALLETS', wallets)
  }

  registry.subscribe(syncMetadata)
  syncMetadata(registry.getMetadata())
  registry.start()
}
