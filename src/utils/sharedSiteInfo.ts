import type { SiteInfo } from './getSiteInfo'
import { parseRoomId } from './roomRouting'

export function parseWebUrl(value: string | undefined): URL | undefined {
  try {
    const url = new URL(value ?? '')
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    return undefined
  }
}

export function sharedSiteInfo(value?: string): SiteInfo {
  const url = parseWebUrl(value)
  return {
    origin: url?.origin ?? '',
    href: url?.origin ?? '',
    hostname: url?.hostname ?? '',
    host: url?.host ?? '',
    title: url?.hostname ?? '',
    icon: '',
    description: ''
  }
}

export function sharedRoomInfo(roomId: string) {
  const room = parseRoomId(roomId)
  return sharedSiteInfo(room?.type === 'domain' ? `https://${room.hostname}` : undefined)
}

const inlineRaster = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+=*$/i

export function safePeerAvatar(value: string) {
  return inlineRaster.test(value) ? value : ''
}

export function safeMarkdownUrl(value: string, key: string) {
  if (key === 'src') return inlineRaster.test(value) ? value : ''
  return parseWebUrl(value)?.href ?? ''
}
