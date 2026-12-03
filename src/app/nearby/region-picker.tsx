import { browser } from 'wxt/browser'
import { ChevronRightIcon, MapPinIcon, SearchIcon, StarIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cities, regionAt, scales } from '@/domain/nearby/region'
import { cn } from '@/utils'

export type Place = [city: string, country: string, latitude: number, longitude: number]
export const placeLabel = ([city, country]: Place) => (city === country ? city : city + ', ' + country)
const starterPlaces: Place[] = cities.map(([name, latitude, longitude]) => {
  const [city, country = city!] = name.split(', ')
  return [city!, country, latitude, longitude]
})
const storageKey = 'ghostchat.nearby.manual-places.v1'
const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/\bturkey\b/g, 'turkiye')
export const nearbyField = 'gc-field h-10 w-full min-w-0 rounded-lg px-2.5 text-sm'

export interface PlacePreferences {
  favorites: string[]
  recent: string[]
}

export const initialPlaces: PlacePreferences = { favorites: [], recent: [] }

export async function readPlaces(): Promise<PlacePreferences> {
  const value = (await browser.storage.local.get(storageKey))[storageKey] as Partial<PlacePreferences> | undefined
  const list = (input: unknown, limit: number) =>
    Array.isArray(input)
      ? input.filter((item): item is string => typeof item === 'string' && item.length <= 160).slice(0, limit)
      : []
  return { favorites: list(value?.favorites, 12), recent: list(value?.recent, 5) }
}

export function savePlaces(value: PlacePreferences) {
  return browser.storage.local.set({ [storageKey]: value })
}

export function useNearbyPlaces() {
  const [places, setPlaces] = useState(starterPlaces)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(browser.runtime.getURL('/nearby-places.json'), { signal: controller.signal })
        if (response.ok) setPlaces((await response.json()) as Place[])
      } catch {
        // The starter list also works when the bundled directory cannot be loaded.
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  return places
}

export function placesByRegion(places: Place[]) {
  const matches = new Map<string, Place>()
  for (const place of [...starterPlaces, ...places]) {
    const hash = regionAt(place[2], place[3])
    if (!hash) continue
    for (const { length } of scales) {
      const region = hash.slice(0, length)
      if (!matches.has(region)) matches.set(region, place)
    }
  }
  return matches
}

export function activityRoomLabel(region: string, place?: Place) {
  return place ? placeLabel(place) : `Area ${region.toUpperCase()}`
}

export function RegionPicker({
  places,
  preferences,
  onPlace
}: {
  places: Place[]
  preferences: PlacePreferences
  onPlace: (place: Place) => void
}) {
  const [search, setSearch] = useState('')
  const terms = normalize(search.trim()).split(/\s+/).filter(Boolean)

  const byLabel = useMemo(() => new Map(places.map((place) => [placeLabel(place), place])), [places])
  const shortcuts = [...new Set([...preferences.favorites, ...preferences.recent])]
    .map((label) => byLabel.get(label))
    .filter((item): item is Place => !!item)
  const results = terms.length
    ? places
        .filter((place) => {
          const label = normalize(placeLabel(place))
          return terms.every((term) => label.includes(term))
        })
        .slice(0, 30)
    : shortcuts.length
      ? shortcuts
      : starterPlaces.slice(0, 12)

  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <label htmlFor="nearby-search" className="text-xs font-semibold">
          Find a place
        </label>
        <div className="relative">
          <SearchIcon className="gc-muted pointer-events-none absolute left-3 top-3 size-4" aria-hidden="true" />
          <input
            id="nearby-search"
            type="search"
            className={cn(nearbyField, 'pl-9')}
            placeholder="Search city or country"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            autoComplete="off"
          />
        </div>
      </div>
      <section
        aria-label={terms.length ? 'Search results' : shortcuts.length ? 'Saved and recent places' : 'Suggested places'}
        className="mt-3"
      >
        <h2 className="gc-muted mb-1 text-xs font-semibold">
          {terms.length ? 'Search results' : shortcuts.length ? 'Saved and recent' : 'Suggested places'}
        </h2>
        {results.length ? (
          <ul className="divide-y divide-[var(--gc-line)]">
            {results.map((item) => (
              <li key={placeLabel(item)}>
                <Button
                  type="button"
                  variant="ghost"
                  className="gc-rail-button h-auto min-h-11 w-full justify-start gap-2.5 px-2 py-1.5 text-left"
                  aria-label={`Join ${placeLabel(item)}`}
                  aria-describedby="nearby-place-disclosure"
                  onClick={(event) => {
                    if (event.nativeEvent.isTrusted) onPlace(item)
                  }}
                >
                  <span className="gc-icon-tile grid size-7 shrink-0 place-items-center rounded-lg">
                    {preferences.favorites.includes(placeLabel(item)) ? (
                      <StarIcon className="size-3.5" aria-hidden="true" />
                    ) : (
                      <MapPinIcon className="size-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-[13px] leading-tight font-semibold">{item[0]}</span>
                    {item[1] !== item[0] && <span className="gc-muted truncate text-xs leading-tight">{item[1]}</span>}
                  </span>
                  <ChevronRightIcon className="gc-muted size-3.5" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="gc-muted py-3 text-sm" role="status">
            No places found. Try another city or country.
          </p>
        )}
      </section>
    </>
  )
}
