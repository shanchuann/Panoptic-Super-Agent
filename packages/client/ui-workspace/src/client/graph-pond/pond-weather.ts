/** City search and current conditions for the optional graph pond. */

/** Weather values the pond can render after a city forecast lookup. */
export type PondWeatherReading = {
  weather: 'sunny' | 'cloudy' | 'rain' | 'snow'
  rainAmount: number
  snowAmount: number
  night: boolean
  temperature: number
}

/** A city selected from the public geocoding results. */
export type PondWeatherLocation = {
  name: string
  admin1: string
  country: string
  latitude: number
  longitude: number
}

/** Recoverable city or forecast lookup failures. */
export type PondWeatherFailure = 'unavailable' | 'timeout' | 'service' | 'invalid' | 'cancelled'

/** Result of an explicitly requested city or forecast lookup. */
export type PondWeatherResult<T> = { ok: true; value: T } | { ok: false; reason: PondWeatherFailure }

type FetchPort = typeof fetch

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  return Object.fromEntries(Object.entries(value))
}

async function lookup<T>(
  url: URL, signal: AbortSignal | undefined, fetcher: FetchPort, decode: (value: unknown) => T | undefined,
): Promise<PondWeatherResult<T>> {
  if (signal?.aborted) return { ok: false, reason: 'cancelled' }
  const request = new AbortController()
  const cancel = () => { request.abort() }
  const timer = setTimeout(cancel, 10_000)
  signal?.addEventListener('abort', cancel, { once: true })
  const stopped = (): PondWeatherResult<T> => ({ ok: false, reason: signal?.aborted ? 'cancelled' : 'timeout' })
  try {
    const response = await fetcher(url, {
      signal: request.signal, referrerPolicy: 'no-referrer', credentials: 'omit', redirect: 'error', cache: 'no-store',
    })
    request.signal.throwIfAborted()
    if (!response.ok) return { ok: false, reason: 'service' }
    const parsed = decode(await response.json())
    request.signal.throwIfAborted()
    return parsed === undefined ? { ok: false, reason: 'invalid' } : { ok: true, value: parsed }
  } catch (error) {
    if (request.signal.aborted) return stopped()
    return { ok: false, reason: error instanceof SyntaxError ? 'invalid' : 'service' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

function decodeLocations(value: unknown): PondWeatherLocation[] | undefined {
  const root = record(value)
  if (root && !('results' in root) && typeof root.generationtime_ms === 'number' && !root.error) return []
  if (!Array.isArray(root?.results) || root.results.length > 5) return
  const locations: PondWeatherLocation[] = []
  for (const raw of root.results) {
    const item = record(raw)
    if (typeof item?.name !== 'string' || !item.name.trim() || typeof item.latitude !== 'number'
      || !Number.isFinite(item.latitude) || item.latitude < -90 || item.latitude > 90
      || typeof item.longitude !== 'number' || !Number.isFinite(item.longitude)
      || item.longitude < -180 || item.longitude > 180) return
    locations.push({
      name: item.name.trim().slice(0, 80),
      admin1: typeof item.admin1 === 'string' ? item.admin1.trim().slice(0, 80) : '',
      country: typeof item.country === 'string' ? item.country.trim().slice(0, 80) : '',
      latitude: item.latitude,
      longitude: item.longitude,
    })
  }
  return locations
}

function decodeForecast(value: unknown): PondWeatherReading | undefined {
  const current = record(record(value)?.current)
  if (!current) return
  const code = current.weather_code
  const rain = current.precipitation
  const snow = current.snowfall
  const day = current.is_day
  const temperature = current.temperature_2m
  if (typeof code !== 'number' || !Number.isInteger(code) || typeof rain !== 'number' || !Number.isFinite(rain) || rain < 0
    || typeof snow !== 'number' || !Number.isFinite(snow) || snow < 0 || (day !== 0 && day !== 1)
    || typeof temperature !== 'number' || !Number.isFinite(temperature)) return
  const weather = code === 0 || code === 1 ? 'sunny'
    : code === 2 || code === 3 || code === 45 || code === 48 ? 'cloudy'
      : [71, 73, 75, 77, 85, 86].includes(code) ? 'snow'
        : [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code) ? 'rain'
          : undefined
  if (!weather) return
  const intensity = (amount: number, scale: number) => Math.round(Math.max(0.15, Math.min(1, amount / scale)) * 100) / 100
  return {
    weather,
    rainAmount: intensity(rain, 12),
    snowAmount: intensity(snow, 8),
    night: day === 0,
    temperature,
  }
}

/** Search city names through the public Open-Meteo geocoding API.
 * @param query - City text entered by the user.
 * @param signal - Cancels the request and ignores a late result.
 * @param fetcher - Fetch implementation for the service boundary.
 * @returns Up to five validated city choices or a recoverable failure.
 */
export async function searchPondWeatherLocations(
  query: string,
  signal?: AbortSignal,
  fetcher: FetchPort = fetch,
): Promise<PondWeatherResult<PondWeatherLocation[]>> {
  const name = query.trim()
  if (name.length < 2 || name.length > 80) return { ok: false, reason: 'invalid' }
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search')
  url.searchParams.set('name', name)
  url.searchParams.set('count', '5')
  url.searchParams.set('language', navigator.language.startsWith('zh') ? 'zh' : 'en')
  url.searchParams.set('format', 'json')
  return lookup(url, signal, fetcher, decodeLocations)
}

/** Read current weather for the city selected by the user.
 * @param location - A validated geocoding result selected by the user.
 * @param signal - Cancels the forecast request and ignores late results.
 * @param fetcher - Fetch implementation for the service boundary.
 * @returns A normalized reading or a recoverable failure.
 */
export async function readPondWeather(
  location: PondWeatherLocation,
  signal?: AbortSignal,
  fetcher: FetchPort = fetch,
): Promise<PondWeatherResult<PondWeatherReading>> {
  const url = new URL('https://api.open-meteo.com/v1/forecast')
  url.searchParams.set('latitude', String(location.latitude))
  url.searchParams.set('longitude', String(location.longitude))
  url.searchParams.set('current', 'weather_code,precipitation,snowfall,is_day,temperature_2m')
  url.searchParams.set('timezone', 'auto')
  return lookup(url, signal, fetcher, decodeForecast)
}
