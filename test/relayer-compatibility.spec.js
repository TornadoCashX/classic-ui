import {
  isRewardAccountAccepted,
  isRewardAccountBound,
  isSupportedRelayerVersion
} from '@/utils/relayerCompatibility'

describe('relayer version policy', () => {
  test.each(['4.1.8', '4.1.9', '4.2.0'])('mainnet accepts modern v4 relayer %s', (version) => {
    expect(isSupportedRelayerVersion(version, 1)).toBe(true)
  })

  test.each(['4.1.6', '4.1.7'])('mainnet explicitly blocks incompatible relayer %s', (version) => {
    expect(isSupportedRelayerVersion(version, 1)).toBe(false)
  })

  test.each(['4.0.10', '4.1.4', '4.1.5', '4.2.0-beta.1', '5.0.0', 'bad'])(
    'mainnet rejects unsupported or unverified relayer %s',
    (version) => {
      expect(isSupportedRelayerVersion(version, 1)).toBe(false)
    }
  )

  test.each([
    [56, '5.0.0-beta.12'],
    [137, '5.0.0-beta.12'],
    [56, '5.0.0'],
    [137, '5.1.2']
  ])('sidechain %i accepts verified v5 relayer %s', (netId, version) => {
    expect(isSupportedRelayerVersion(version, netId)).toBe(true)
  })

  test.each([
    [56, '4.1.8'],
    [137, '5.0.0-beta.11'],
    [137, '5.0.0-beta.12-rc.1'],
    [56, '6.0.0']
  ])('sidechain %i rejects incompatible relayer %s', (netId, version) => {
    expect(isSupportedRelayerVersion(version, netId)).toBe(false)
  })
})

describe('registered relayer reward account binding', () => {
  const owner = '0x0A5B2bF3cCfB44C1D22F07Eed9553eCba752D4aD'
  const different = '0x0000000000000000000000000000000000000001'

  test('mainnet accepts the registered owner as rewardAccount', () => {
    expect(isRewardAccountAccepted(1, owner, owner)).toBe(true)
  })

  test('mainnet rejects a different rewardAccount', () => {
    expect(isRewardAccountAccepted(1, different, owner)).toBe(false)
  })

  test('mainnet address comparison is case-insensitive', () => {
    expect(isRewardAccountAccepted(1, owner.toLowerCase(), owner)).toBe(true)
    expect(isRewardAccountBound(owner.toLowerCase(), owner)).toBe(true)
    expect(isRewardAccountBound(owner.toUpperCase().replace('0X', '0x'), owner)).toBe(true)
  })

  test.each([10, 56, 61, 100, 137, 42161, 43114])(
    'sidechain %i does not require rewardAccount to equal registered address',
    (netId) => {
      expect(isRewardAccountAccepted(netId, different, owner)).toBe(true)
      expect(isRewardAccountAccepted(netId, undefined, owner)).toBe(true)
    }
  )

  test('custom relayers without a registered address remain exempt', () => {
    expect(isRewardAccountAccepted(1, different, undefined)).toBe(true)
    expect(isRewardAccountBound(different, undefined)).toBe(true)
  })

  test('malformed mainnet rewardAccount is rejected when an owner is known', () => {
    expect(isRewardAccountAccepted(1, undefined, owner)).toBe(false)
    expect(isRewardAccountBound(undefined, owner)).toBe(false)
    expect(isRewardAccountBound('', owner)).toBe(false)
  })
})
