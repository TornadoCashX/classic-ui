<template>
  <b-loading v-model="enabled">
    <div class="loading-container">
      <div class="loading-tornado" data-test="tornado_loader"></div>
      <div class="loading-message">{{ message }}...</div>
      <div v-if="progress >= 0" class="loading-message">{{ progress }}%</div>
    </div>
  </b-loading>
</template>
<script>
import { mapState } from 'vuex'
export default {
  computed: {
    ...mapState('metamask', ['providerName']),
    ...mapState('loading', ['enabled', 'message', 'progress'])
  }
}
</script>
