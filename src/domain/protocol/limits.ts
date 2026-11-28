import * as v from 'valibot'
import { WEB_RTC_MAX_MESSAGE_SIZE } from '../../constants/config'

const encoder = new TextEncoder()

export const Identifier = v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_-]{1,80}$/))
export const Body = v.pipe(v.string(), v.maxLength(WEB_RTC_MAX_MESSAGE_SIZE))
export const Avatar = v.pipe(v.string(), v.maxLength(8192))
export const Index = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
export const Timestamp = v.pipe(
  Index,
  v.check((value) => value <= Date.now() + 5 * 60_000)
)

export function withinWireLimit(value: string) {
  return value.length <= WEB_RTC_MAX_MESSAGE_SIZE && encoder.encode(value).byteLength <= WEB_RTC_MAX_MESSAGE_SIZE
}
