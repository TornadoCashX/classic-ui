export const configureMainnetGasOracle = (oracle) => {
  // Keep the reduced Glamsterdam tip floor.
  oracle.oracle.eip1559.configuration.minPriority = 0.05

  // @tornado/gas-price-oracle still lists the discontinued GasNow endpoint as
  // an off-chain legacy source. Remove it so a failed EIP-1559 estimate goes
  // directly to the on-chain Chainlink oracle and the configured RPC.
  if (oracle.oracle.legacy?.offChainOracles) {
    delete oracle.oracle.legacy.offChainOracles.etherchain
  }

  return oracle
}
