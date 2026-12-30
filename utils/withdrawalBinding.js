const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const normalizeAddress = (value) => String(value || '').toLowerCase()

export function normalizeWithdrawalIdentity({ currency, amount, netId }) {
  return {
    currency: String(currency || '').toLowerCase(),
    amount: String(amount),
    netId: Number(netId)
  }
}

export function sameWithdrawalIdentity(left, right) {
  const a = normalizeWithdrawalIdentity(left)
  const b = normalizeWithdrawalIdentity(right)
  return a.currency === b.currency && a.amount === b.amount && a.netId === b.netId
}

export function sameRelayerEndpoint(left, right) {
  if (!left || !right) return false
  const leftAddress = left.relayerAddress || left.address
  const rightAddress = right.relayerAddress || right.address
  const leftUrl = left.url || left.relayerUrl
  const rightUrl = right.url || right.relayerUrl
  return (
    normalizeAddress(leftAddress) === normalizeAddress(rightAddress) &&
    typeof leftUrl === 'string' &&
    leftUrl.length > 0 &&
    leftUrl === rightUrl
  )
}

/**
 * Validate that a quote belongs to this exact note and selected relayer.
 * Returns an immutable binding stored alongside the generated proof.
 */
export function bindWithdrawalQuote(quote, { note, relayer }) {
  if (
    !quote ||
    !note ||
    !relayer ||
    typeof quote.relayerAddress !== 'string' ||
    typeof quote.fee === 'undefined' ||
    typeof quote.refund === 'undefined'
  ) {
    throw new Error('Missing final withdrawal quote')
  }
  const identity = normalizeWithdrawalIdentity(note)
  if (!sameWithdrawalIdentity(quote, identity)) {
    throw new Error('Withdrawal quote does not match this note')
  }
  if (
    typeof quote.relayerAddress !== 'string' ||
    !ADDRESS.test(quote.relayerAddress) ||
    typeof quote.relayerUrl !== 'string' ||
    !quote.relayerUrl
  ) {
    throw new Error('Missing final withdrawal quote identity')
  }
  if (!sameRelayerEndpoint(quote, relayer)) {
    throw new Error('Selected relayer changed while generating the proof. Please try again.')
  }
  return Object.freeze({
    ...identity,
    relayerAddress: quote.relayerAddress,
    relayerUrl: quote.relayerUrl,
    fee: String(quote.fee),
    refund: String(quote.refund)
  })
}

export function assertProofMatchesBinding(cachedProof, { note, relayer }) {
  if (!cachedProof || !cachedProof.proof || !Array.isArray(cachedProof.args) || !cachedProof.binding) {
    throw new Error('Withdrawal proof is missing its fee and relayer binding. Please regenerate it.')
  }
  const { binding, args } = cachedProof
  if (!sameWithdrawalIdentity(binding, note)) {
    throw new Error('Withdrawal proof does not match this note. Please regenerate it.')
  }
  if (!sameRelayerEndpoint(binding, relayer)) {
    throw new Error('Selected relayer changed after the proof was generated. Please regenerate it.')
  }
  const proofAddress = `0x${BigInt(args[3])
    .toString(16)
    .padStart(40, '0')}`
  if (
    normalizeAddress(proofAddress) !== normalizeAddress(binding.relayerAddress) ||
    BigInt(args[4]) !== BigInt(binding.fee) ||
    BigInt(args[5]) !== BigInt(binding.refund)
  ) {
    throw new Error('Withdrawal proof does not match its bound quote. Please regenerate it.')
  }
  return binding
}
