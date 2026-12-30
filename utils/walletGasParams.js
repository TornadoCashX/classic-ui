import BN from 'bignumber.js'

/**
 * Build wallet transaction fee parameters without mutating Vuex state.
 * On an explicit legacy retry all fee parameters are omitted so the wallet's
 * own legacy/EIP-1559 estimator chooses them, avoiding an unchanged retry loop.
 */
export function buildWalletGasParams(gasParams, netId, eipDisable = false) {
  const result = { ...(gasParams || {}) }
  if (eipDisable) {
    delete result.maxFeePerGas
    delete result.maxPriorityFeePerGas
    delete result.gasPrice
    return result
  }

  if (Number(netId) === 1 && result.maxFeePerGas != null && result.maxPriorityFeePerGas != null) {
    // Leave room for base-fee growth: maxFee = 2 * baseFee + tip.
    const baseFee = BN(result.maxFeePerGas).minus(result.maxPriorityFeePerGas)
    result.maxFeePerGas = '0x' + baseFee.plus(result.maxFeePerGas).toString(16)
  } else if (Number(netId) === 1) {
    // Without an EIP-1559 estimate, let the wallet choose its fee fields.
    delete result.gasPrice
  }
  return result
}
