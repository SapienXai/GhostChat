export const NEARBY_LOCATION_PORT = 'ghostchat.nearby.location.v1'
export const LOCATION_PAGE = '/nearby-location.html'
export type LocationResult =
  | { status: 'located'; region: string }
  | { status: 'denied' | 'unavailable' | 'timeout' | 'cancelled' }
