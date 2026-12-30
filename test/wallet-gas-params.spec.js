import { buildWalletGasParams } from '@/utils/walletGasParams'

describe('wallet transaction fee fallback', () => {
  const eip1559 = { maxFeePerGas: '0x3e95ba80', maxPriorityFeePerGas: '0x2faf080' }

  test('mainnet EIP-1559 estimate uses 2 * baseFee + tip without mutating input', () => {
    const original = { ...eip1559 }
    const result = buildWalletGasParams(original, 1)
    expect(result.maxFeePerGas).toBe('0x' + (2050000000).toString(16))
    expect(result.maxPriorityFeePerGas).toBe(eip1559.maxPriorityFeePerGas)
    expect(original).toEqual(eip1559)
  })

  test.each([false, true])(
    'mainnet legacy estimate removes gasPrice for wallet EIP-1559 estimation (retry=%s)',
    (retry) => {
      expect(buildWalletGasParams({ gasPrice: '0x1234' }, 1, retry)).toEqual({})
    }
  )

  test('explicit EIP-1559 rejection retry removes every fee field so wallet chooses its legacy fee', () => {
    expect(buildWalletGasParams({ ...eip1559, gasPrice: '0x1234' }, 1, true)).toEqual({})
  })

  test.each([56, 137, 42161])('sidechain %i keeps oracle fee parameters unchanged', (netId) => {
    const estimate = { gasPrice: '0x1234', maxFeePerGas: '0x5678', maxPriorityFeePerGas: '0x9' }
    expect(buildWalletGasParams(estimate, netId)).toEqual(estimate)
    expect(buildWalletGasParams(estimate, netId, true)).toEqual({})
  })
})
