import { resolveVersionNotification } from '@/utils/versionNotice'

describe('new version notification', () => {
  test('a fresh incognito visit establishes a baseline without notifying', () => {
    expect(resolveVersionNotification('1d258f8', null)).toEqual({
      notify: false,
      versionToStore: '1d258f8'
    })
  })

  test('opening the same deployed version again does not notify', () => {
    expect(resolveVersionNotification('1d258f8', '1d258f8')).toEqual({
      notify: false,
      versionToStore: '1d258f8'
    })
  })

  test('a returning browser is notified only after the deployed commit changes', () => {
    expect(resolveVersionNotification('abcdef1', '1d258f8')).toEqual({
      notify: true,
      versionToStore: 'abcdef1'
    })
  })

  test('missing or debug build versions never trigger a notification', () => {
    expect(resolveVersionNotification(undefined, null)).toEqual({
      notify: false,
      versionToStore: null
    })
    expect(resolveVersionNotification('debug', null)).toEqual({
      notify: false,
      versionToStore: null
    })
    expect(resolveVersionNotification('debug', '1d258f8')).toEqual({
      notify: false,
      versionToStore: '1d258f8'
    })
  })

  test('a previous debug baseline is replaced silently by a real deployment', () => {
    expect(resolveVersionNotification('abcdef1', 'debug')).toEqual({
      notify: false,
      versionToStore: 'abcdef1'
    })
  })
})
