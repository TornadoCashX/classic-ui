export const SEEN_VERSION_STORAGE_KEY = 'seenAppVersion'

// A first visit has no previous version to compare with, so it must only
// establish a baseline. Notify only when a returning browser sees a different
// deployed commit.
export function resolveVersionNotification(currentVersion, previousVersion) {
  if (!currentVersion || currentVersion === 'debug') {
    return { notify: false, versionToStore: previousVersion || null }
  }

  if (!previousVersion || previousVersion === 'debug') {
    return { notify: false, versionToStore: currentVersion }
  }

  if (previousVersion === currentVersion) {
    return { notify: false, versionToStore: currentVersion }
  }

  return { notify: true, versionToStore: currentVersion }
}
