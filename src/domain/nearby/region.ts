const alphabet = '0123456789bcdefghjkmnpqrstuvwxyz'

export const scales = [
  { length: 2, label: 'Wide region' },
  { length: 4, label: 'Metro area' },
  { length: 5, label: 'City area' }
] as const

export const cities = [
  ['Ankara, Türkiye', 39.9334, 32.8597],
  ['Athens, Greece', 37.9838, 23.7275],
  ['Berlin, Germany', 52.52, 13.405],
  ['Buenos Aires, Argentina', -34.6037, -58.3816],
  ['Cape Town, South Africa', -33.9249, 18.4241],
  ['Dubai, UAE', 25.2048, 55.2708],
  ['Istanbul, Türkiye', 41.018, 28.974],
  ['İzmir, Türkiye', 38.4237, 27.1428],
  ['Lagos, Nigeria', 6.5244, 3.3792],
  ['London, UK', 51.502, -0.119],
  ['Longyearbyen, Norway', 78.221, 15.621],
  ['Mexico City, Mexico', 19.4326, -99.1332],
  ['Mumbai, India', 19.076, 72.8777],
  ['New York, USA', 40.722, -73.996],
  ['Paris, France', 48.858, 2.353],
  ['San Francisco, USA', 37.784, -122.4],
  ['São Paulo, Brazil', -23.5505, -46.6333],
  ['Singapore', 1.3521, 103.8198],
  ['Sydney, Australia', -33.8688, 151.2093],
  ['Tokyo, Japan', 35.687, 139.749],
  ['Toronto, Canada', 43.665, -79.389]
] as const

export function isRegion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0123456789bcdefghjkmnpqrstuvwxyz]+$/.test(value) &&
    scales.some(({ length }) => length === value.length)
  )
}

export function regionAt(latitude: number, longitude: number) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    return
  const bounds = [
    [-180, 180],
    [-90, 90]
  ]
  const point = [longitude, latitude]
  let hash = ''
  let value = 0
  for (let bit = 0; bit < 25; bit++) {
    const axis = bit % 2
    const range = bounds[axis]!
    const middle = (range[0]! + range[1]!) / 2
    const upper = point[axis]! >= middle
    range[upper ? 0 : 1] = middle
    value = (value << 1) | Number(upper)
    if (bit % 5 === 4) {
      hash += alphabet[value]!
      value = 0
    }
  }
  return hash
}

export function regionCenter(region: string) {
  const bounds = [
    [-180, 180],
    [-90, 90]
  ]
  let bit = 0
  for (const letter of region) {
    const value = alphabet.indexOf(letter)
    for (let mask = 16; mask > 0; mask >>= 1) {
      const range = bounds[bit++ % 2]!
      range[value & mask ? 0 : 1] = (range[0]! + range[1]!) / 2
    }
  }
  const [[west, east], [south, north]] = bounds as [[number, number], [number, number]]
  return { latitude: (south + north) / 2, longitude: (west + east) / 2 }
}
