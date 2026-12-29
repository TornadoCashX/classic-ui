import { parseSemanticVersion } from '@/utils/stringUtils'

// Docker Hub currently publishes the sidechain v5 relayer as a beta image.
// Allow only the exact prerelease that was verified, never arbitrary betas.
const VERIFIED_SIDECHAIN_PRERELEASES = ['5.0.0-beta.12']

export function isSupportedRelayerVersion(version, netId) {
  if (typeof version !== 'string') return false

  let parsed
  try {
    parsed = parseSemanticVersion(version)
  } catch (e) {
    return false
  }
  if (!parsed) return false

  const { major, minor, patch, prerelease } = parsed

  if (Number(netId) === 1) {
    if (prerelease || major !== '4') return false
    const minorNumber = Number(minor)
    // 4.1.8 introduced the Glamsterdam gas table and 0.05 gwei tip floor.
    // Older 4.1.x nodes use the legacy 3 gwei floor and are intentionally
    // excluded to avoid reverse-incentivising relayers onto the old policy.
    return minorNumber > 1 || (minorNumber === 1 && Number(patch) >= 8)
  }

  if (prerelease) return VERIFIED_SIDECHAIN_PRERELEASES.includes(version)
  return major === '5'
}

// Compare a relayer's advertised reward address with its registered address.
export function isRewardAccountBound(rewardAccount, relayerAddress) {
  if (!relayerAddress) return true
  if (typeof rewardAccount !== 'string') return false
  return rewardAccount.toLowerCase() === String(relayerAddress).toLowerCase()
}

// The registered-owner binding is a mainnet requirement (for example, TORN
// burning depends on it). Sidechain relayers may use a separate rewardAccount.
// Custom relayers have no registered address and remain exempt on every chain.
export function isRewardAccountAccepted(netId, rewardAccount, relayerAddress) {
  if (Number(netId) !== 1 || !relayerAddress) return true
  return isRewardAccountBound(rewardAccount, relayerAddress)
}
