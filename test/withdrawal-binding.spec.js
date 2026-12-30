import { bindWithdrawalQuote, assertProofMatchesBinding } from '@/utils/withdrawalBinding'

const OLD_ADDRESS = '0x' + '11'.repeat(20)
const NEW_ADDRESS = '0x' + '22'.repeat(20)
const OLD_URL = 'https://old-relayer.example/'
const NEW_URL = 'https://new-relayer.example/'

const relayer = { address: NEW_ADDRESS, url: NEW_URL }
const note = { netId: '1', currency: 'dai', amount: '1000' }
const quote = {
  relayerAddress: NEW_ADDRESS,
  relayerUrl: NEW_URL,
  netId: 1,
  currency: 'dai',
  amount: '1000',
  fee: '12345',
  refund: '67890'
}

const fixedHex = (value, bytes) =>
  `0x${BigInt(value)
    .toString(16)
    .padStart(bytes * 2, '0')}`
const proofFor = (binding) => ({
  proof: '0xproof',
  binding,
  args: [
    fixedHex(1, 32),
    fixedHex(2, 32),
    fixedHex(3, 20),
    fixedHex(binding.relayerAddress, 20),
    fixedHex(binding.fee, 32),
    fixedHex(binding.refund, 32)
  ]
})

describe('withdrawal quote and proof binding', () => {
  test('binds a quote to the exact note currency, amount, network, relayer address and URL', () => {
    const binding = bindWithdrawalQuote(quote, { note, relayer })
    expect(binding).toMatchObject({
      currency: 'dai',
      amount: '1000',
      netId: 1,
      relayerAddress: NEW_ADDRESS,
      relayerUrl: NEW_URL,
      fee: '12345',
      refund: '67890'
    })
    expect(Object.isFrozen(binding)).toBe(true)
  })

  test.each([
    ['currency', { currency: 'usdc' }],
    ['amount', { amount: '100' }],
    ['network', { netId: 56 }],
    ['relayer address', { relayerAddress: OLD_ADDRESS }],
    ['relayer URL', { relayerUrl: OLD_URL }]
  ])('rejects a quote with a different %s', (_label, changed) => {
    expect(() => bindWithdrawalQuote({ ...quote, ...changed }, { note, relayer })).toThrow(
      /does not match|relayer changed/
    )
  })

  test('accepts only the proof whose relayer address, fee and refund match its binding', () => {
    const binding = bindWithdrawalQuote(quote, { note, relayer })
    expect(assertProofMatchesBinding(proofFor(binding), { note, relayer })).toBe(binding)
  })

  test.each([
    ['missing binding', (proof) => ({ ...proof, binding: undefined })],
    [
      'tampered fee',
      (proof) => ({ ...proof, args: proof.args.map((arg, i) => (i === 4 ? fixedHex(1, 32) : arg)) })
    ],
    [
      'tampered refund',
      (proof) => ({ ...proof, args: proof.args.map((arg, i) => (i === 5 ? fixedHex(1, 32) : arg)) })
    ],
    [
      'tampered relayer',
      (proof) => ({ ...proof, args: proof.args.map((arg, i) => (i === 3 ? fixedHex(OLD_ADDRESS, 20) : arg)) })
    ]
  ])('rejects %s before relayer submission', (_label, tamper) => {
    const binding = bindWithdrawalQuote(quote, { note, relayer })
    expect(() => assertProofMatchesBinding(tamper(proofFor(binding)), { note, relayer })).toThrow(
      /binding|does not match its bound quote/
    )
  })

  test('rejects a proof after relayer address or URL changes, even for another note of the same pool', () => {
    const binding = bindWithdrawalQuote(quote, { note, relayer })
    const cachedProof = proofFor(binding)
    expect(() =>
      assertProofMatchesBinding(cachedProof, { note, relayer: { address: OLD_ADDRESS, url: NEW_URL } })
    ).toThrow(/relayer changed/)
    expect(() =>
      assertProofMatchesBinding(cachedProof, { note, relayer: { address: NEW_ADDRESS, url: OLD_URL } })
    ).toThrow(/relayer changed/)
    expect(() =>
      assertProofMatchesBinding(cachedProof, { note: { ...note, amount: '100' }, relayer })
    ).toThrow(/does not match this note/)
  })
})
