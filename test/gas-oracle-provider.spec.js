import { TornadoFeeOracleV4 } from '@tornado/tornado-oracles'
import { configureMainnetGasOracle } from '@/utils/gasOracle'

describe('mainnet gas oracle providers', () => {
  test('removes the discontinued Etherchain source while retaining on-chain fallback and the 0.05 gwei tip', () => {
    const oracle = new TornadoFeeOracleV4(1, 'http://127.0.0.1:1', {
      instant: 80,
      fast: 50,
      standard: 25,
      low: 8
    })

    expect(oracle.oracle.legacy.offChainOracles.etherchain).toBeDefined()
    expect(configureMainnetGasOracle(oracle)).toBe(oracle)
    expect(oracle.oracle.legacy.offChainOracles.etherchain).toBeUndefined()
    expect(oracle.oracle.legacy.onChainOracles.chainlink).toBeDefined()
    expect(oracle.oracle.eip1559.configuration.minPriority).toBe(0.05)
  })
})
