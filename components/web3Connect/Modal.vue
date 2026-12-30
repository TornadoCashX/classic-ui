<template>
  <div class="modal-card box box-modal is-wallet-modal">
    <header class="box-modal-header is-spaced">
      <div class="box-modal-title">{{ $t('yourWallet') }}</div>
      <button type="button" class="delete" data-test="close_popup_button" @click="$emit('close')" />
    </header>
    <div class="note">
      {{ $t('pleaseSelectYourWeb3Wallet') }}
    </div>
    <div class="field is-grouped is-grouped-centered is-grouped-multiline wallets">
      <div v-for="wallet in discoveredWallets" :key="wallet.uuid" class="control">
        <button
          class="button is-small is-background"
          :class="walletIcon(wallet) ? 'has-wallet-icon' : 'is-generic is-injected-wallet'"
          :data-test="wallet.rdns === 'io.metamask' ? 'choose_metamask_option' : undefined"
          @click="_web3Connect(wallet)"
        >
          <img v-if="walletIcon(wallet)" :src="walletIcon(wallet)" class="wallet-icon" alt="" />
          <span>{{ wallet.name }}</span>
        </button>
      </div>
      <div v-if="!hasMetaMask" class="control">
        <button class="button is-small is-dark is-metamask" @click="onBoarding">
          Install Metamask
        </button>
      </div>
    </div>
  </div>
</template>
<script>
import Metamask from '@metamask/onboarding'
import { mapState } from 'vuex'

export default {
  props: {
    web3Connect: {
      type: Function,
      required: true
    }
  },
  computed: {
    ...mapState('metamask', ['discoveredWallets']),
    hasMetaMask() {
      return this.discoveredWallets.some((wallet) => wallet.rdns === 'io.metamask')
    }
  },
  mounted() {
    this.onboarding = new Metamask()
  },
  methods: {
    onBoarding() {
      this.onboarding.startOnboarding()
    },
    walletIcon(wallet) {
      const icon = wallet && wallet.icon
      return typeof icon === 'string' && /^data:image\/(png|jpe?g|webp|gif|svg\+xml);/i.test(icon) ? icon : ''
    },
    async _web3Connect(selection) {
      await this.web3Connect(selection)

      this.$parent.close()
    }
  }
}
</script>
<style scoped>
.button.has-wallet-icon::before {
  content: none;
  display: none;
}

.wallet-icon {
  width: 36px;
  height: 36px;
  margin: 0.25rem 0 0.375rem;
  object-fit: contain;
}
</style>
