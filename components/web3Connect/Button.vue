<template>
  <b-button :type="type" v-bind="$attrs" @click="onLogIn">{{ $t(actionText) }}</b-button>
</template>

<script>
import { mapActions, mapState } from 'vuex'

import Web3Connect from './Modal'

import { detectMob } from '@/utils'

export default {
  inheritAttrs: false,
  props: {
    type: {
      type: String,
      default: 'is-primary'
    },
    actionText: {
      type: String,
      default: () => 'connect'
    }
  },
  computed: {
    ...mapState('metamask', ['discoveredWallets'])
  },
  methods: {
    ...mapActions('metamask', ['initialize']),
    async web3Connect(selection) {
      this.$store.dispatch('loading/enable', {})
      try {
        const payload =
          typeof selection === 'string'
            ? { providerName: selection }
            : {
                providerName: 'injected',
                walletUuid: selection.uuid,
                walletRdns: selection.rdns
              }
        await this.initialize(payload)
      } catch (e) {
        console.error(e)
      }
      this.$store.dispatch('loading/disable')
    },
    onLogIn() {
      if (detectMob() && this.discoveredWallets.length === 1) {
        this.web3Connect(this.discoveredWallets[0])
        return
      }

      this.$buefy.modal.open({
        parent: this,
        component: Web3Connect,
        hasModalCard: true,
        width: 440,
        props: {
          web3Connect: this.web3Connect
        }
      })
    }
  }
}
</script>
