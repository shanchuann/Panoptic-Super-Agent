/** One forecast subscription shared by all mounted pond surfaces on the page. */
import { useSyncExternalStore } from 'react'
import { changeAppearance, observePondAppearance, pondAppearanceSnapshot } from './preference.ts'
import { readPondWeather } from './pond-weather.ts'
import type { PondWeatherFailure, PondWeatherLocation } from './pond-weather.ts'

type Status = { state: 'idle' | 'loading' | PondWeatherFailure } | { state: 'ready'; temperature: number }
const idle: Status = { state: 'idle' }
let status: Status = idle
let city: PondWeatherLocation | null = null
let inFlight: AbortController | undefined
let timer: number | undefined
let refreshAt = 0
let detach: (() => void) | undefined
const subscribers = new Set<() => void>()

function announce(next: Status) {
  if (status === next) return
  status = next
  for (const notify of subscribers) notify()
}

function stop() {
  inFlight?.abort()
  inFlight = undefined
  window.clearTimeout(timer)
  timer = undefined
}

function matches(location: PondWeatherLocation | null) {
  return location === city || (city !== null && location !== null &&
    city.latitude === location.latitude && city.longitude === location.longitude &&
    city.name === location.name && city.admin1 === location.admin1 && city.country === location.country)
}

function update() {
  const { weatherLocation } = pondAppearanceSnapshot().value
  if (!matches(weatherLocation)) {
    stop()
    city = weatherLocation
    refreshAt = 0
    announce(idle)
  }
  if (!city || subscribers.size === 0 || document.visibilityState === 'hidden') {
    stop()
    if (status.state === 'loading') announce(idle)
    return
  }
  if (inFlight) return
  window.clearTimeout(timer)
  const remaining = refreshAt - Date.now()
  if (remaining > 0) {
    timer = window.setTimeout(update, Math.min(remaining, 15 * 60_000))
    return
  }
  const request = new AbortController()
  inFlight = request
  announce({ state: 'loading' })
  void readPondWeather(city, request.signal).then((result) => {
    if (request.signal.aborted || inFlight !== request) return
    inFlight = undefined
    const latest = pondAppearanceSnapshot().value
    if (!matches(latest.weatherLocation)) {
      update()
      return
    }
    refreshAt = Date.now() + 15 * 60_000
    if (result.ok) {
      const { temperature, weather, night, rainAmount, snowAmount } = result.value
      announce({ state: 'ready', temperature })
      if (latest.weather !== weather || latest.night !== night ||
          latest.rainAmount !== rainAmount || latest.snowAmount !== snowAmount) {
        changeAppearance({ ...latest, weather, night, rainAmount, snowAmount })
      }
    } else {
      announce({ state: result.reason })
    }
    update()
  })
}

function subscribe(notify: () => void) {
  subscribers.add(notify)
  if (subscribers.size === 1) {
    detach = observePondAppearance(update)
    document.addEventListener('visibilitychange', update)
    update()
  }
  return () => {
    subscribers.delete(notify)
    if (subscribers.size) return
    detach?.()
    detach = undefined
    document.removeEventListener('visibilitychange', update)
    stop()
    if (status.state === 'loading') status = idle
  }
}

const snapshot = () => status
const inactive = () => () => undefined

/**
 * Watch the chosen city's weather only while a pond is in use.
 * @param active - Whether this view currently displays the pond or its settings.
 * @returns Transient request state, shared with the other pond views on this page.
 */
export function usePondForecast(active: boolean): Status {
  return useSyncExternalStore(active ? subscribe : inactive, snapshot)
}

/** Refresh a selected city immediately without starting a second in-flight request. */
export function refreshPondForecast(): void {
  refreshAt = 0
  update()
}
