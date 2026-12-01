import { browser } from 'wxt/browser'
import { CrosshairIcon, SearchIcon, StarIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cities } from '@/domain/nearby/region'
import { cn } from '@/utils'

export type Place = [city: string, country: string, latitude: number, longitude: number]
export const placeLabel = ([city, country]: Place) => (city === country ? city : city + ', ' + country)
const starterPlaces: Place[] = cities.map(([name, latitude, longitude]) => {
  const [city, country = city!] = name.split(', ')
  return [city!, country, latitude, longitude]
})
const storageKey = 'ghostchat.nearby.manual-places.v1'
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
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

export function RegionPicker({
  place,
  preferences,
  onPlace,
  onFavorite,
  onLocate,
  locating,
  usingLocation
}: {
  place?: Place
  preferences: PlacePreferences
  onPlace: (place?: Place) => void
  onFavorite: (place: Place) => void
  onLocate: () => void
  locating: boolean
  usingLocation: boolean
}) {
  const [places, setPlaces] = useState(starterPlaces)
  const [country, setCountry] = useState('')
  const [search, setSearch] = useState('')
  const [showingFallback, setShowingFallback] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(browser.runtime.getURL('/nearby-places.json'), { signal: controller.signal })
        if (!response.ok) throw new Error('Local cities unavailable')
        setPlaces((await response.json()) as Place[])
      } catch {
        if (!controller.signal.aborted) setShowingFallback(true)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  const byLabel = useMemo(() => new Map(places.map((place) => [placeLabel(place), place])), [places])
  const groups = useMemo(() => {
    const countries = new Map<string, Place[]>()
    const terms = normalize(search.trim()).split(/\s+/)
    for (const item of places) {
      if (country && item[1] !== country) continue
      const label = normalize(placeLabel(item))
      if (!terms.every((term) => label.includes(term))) continue
      const group = countries.get(item[1]) ?? []
      group.push(item)
      countries.set(item[1], group)
    }
    if (place && !countries.get(place[1])?.some((item) => placeLabel(item) === placeLabel(place))) {
      countries.set(place[1], [...(countries.get(place[1]) ?? []), place])
    }
    return [...countries]
  }, [places, search, country, place])
  const countries = useMemo(
    () => [...new Set(places.map((place) => place[1]))].sort((a, b) => a.localeCompare(b)),
    [places]
  )
  const selected = place ? placeLabel(place) : ''
  const pinned = !!place && preferences.favorites.includes(selected)
  const shortcuts = [...new Set([...preferences.favorites, ...preferences.recent])]
    .map((label) => byLabel.get(label))
    .filter((item): item is Place => !!item)
  return (
    <div className="space-y-3">
      {shortcuts.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Saved and recent regions" role="group">
          {shortcuts.map((item) => (
            <Button
              key={placeLabel(item)}
              type="button"
              size="xs"
              variant="outline"
              disabled={locating}
              className="gc-rail-button h-7 rounded-lg border-[var(--gc-line)] px-2"
              onClick={() => {
                setCountry('')
                setSearch('')
                onPlace(item)
              }}
            >
              {preferences.favorites.includes(placeLabel(item)) && <StarIcon className="size-3" aria-hidden="true" />}
              {item[0]}
            </Button>
          ))}
        </div>
      )}
      <div className="grid min-w-0 grid-cols-[1.1fr_1fr] gap-2.5">
        <label className="grid min-w-0 gap-1 text-xs font-semibold">
          Search cities
          <span className="relative">
            <SearchIcon className="gc-muted pointer-events-none absolute left-2.5 top-3 size-4" aria-hidden="true" />
            <input
              type="search"
              className={cn(nearbyField, 'pl-8')}
              placeholder="City or country"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
            />
          </span>
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-semibold">
          Country
          <select className={nearbyField} value={country} onChange={(event) => setCountry(event.target.value)}>
            <option value="">All countries</option>
            {countries.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1 text-xs font-semibold">
          Choose a city
          <select
            className={nearbyField}
            value={selected}
            disabled={locating}
            onChange={(event) => onPlace(byLabel.get(event.target.value))}
          >
            <option value="">{usingLocation ? 'Using approximate location' : 'Select a city'}</option>
            {groups.map(([name, list]) => (
              <optgroup key={name} label={name}>
                {list.map((item) => (
                  <option key={placeLabel(item)} value={placeLabel(item)}>
                    {placeLabel(item)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="gc-rail-button h-10 w-10 rounded-lg border-[var(--gc-line)]"
          disabled={!place || locating}
          aria-label="Favorite region"
          aria-pressed={pinned}
          title={pinned ? 'Remove favorite' : 'Save favorite'}
          onClick={() => {
            if (place) onFavorite(place)
          }}
        >
          <StarIcon aria-hidden="true" className={pinned ? 'fill-current' : undefined} />
        </Button>
      </div>
      {!groups.length && (
        <p role="status" className="gc-muted text-xs">
          No matching cities. Try a different city or country.
        </p>
      )}
      {showingFallback && (
        <p role="status" className="gc-muted text-xs">
          Showing the built-in city list.
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="gc-rail-button -ml-1 h-8 rounded-lg px-1.5"
        disabled={locating}
        onClick={onLocate}
      >
        <CrosshairIcon className="size-4" aria-hidden="true" />
        {locating ? 'Getting location…' : 'Use approximate location'}
      </Button>
    </div>
  )
}
