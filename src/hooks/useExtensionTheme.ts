import { useSyncExternalStore } from 'react'
import type { UserInfo } from '@/domain/UserInfo'

const query = '(prefers-color-scheme: dark)'
const systemIsDark = () => window.matchMedia(query).matches
const subscribe = (notify: () => void) => {
  const preference = window.matchMedia(query)
  preference.addEventListener('change', notify)
  return () => preference.removeEventListener('change', notify)
}
const noSubscription = () => () => {}

export default function useExtensionTheme(theme: UserInfo['themeMode'] = 'system') {
  const dark = useSyncExternalStore(theme === 'system' ? subscribe : noSubscription, systemIsDark)
  return theme === 'system' ? (dark ? 'dark' : 'light') : theme
}
