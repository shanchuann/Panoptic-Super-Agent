/** Shared browser-local pond appearance. It never reads workspace or conversation storage. */
import { useSyncExternalStore } from 'react'
import type { PondWeatherLocation } from './pond-weather.ts'

const key = 'pcs.graph.pond.v1'

/** All appearance values are local to this Web origin. Percentages are whole numbers. */
export type PondAppearance = {
  style: 'original' | 'pixel'
  transparency: number
  saturation: number
  season: 'spring' | 'summer' | 'autumn' | 'winter'
  weather: 'sunny' | 'cloudy' | 'rain' | 'snow'
  weatherLocation: PondWeatherLocation | null
  night: boolean
  fps: 30 | 60
  speed: number
  rainAmount: number
  snowAmount: number
  feedMode: boolean
  turtles: boolean
  crabs: boolean
  butterflies: boolean
  frogs: boolean
  paused: boolean
}

/** Low-contrast autumn artwork for new browsers and for an explicit reset. */
export const defaultAppearance: Readonly<PondAppearance> = Object.freeze({
  style: 'pixel', fps: 30, transparency: 66, saturation: 0, season: 'autumn', weather: 'sunny', night: false,
  speed: 1, rainAmount: 0.5, snowAmount: 0.5, feedMode: true, turtles: true, crabs: true,
  weatherLocation: null,
  butterflies: true, frogs: true, paused: false,
})

function between(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function validWeatherLocation(value: unknown): value is PondWeatherLocation | null {
  if (value === null) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const location: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return Object.keys(location).length === 5 &&
    typeof location.name === 'string' && location.name.length > 0 && location.name.length <= 80 &&
    typeof location.admin1 === 'string' && location.admin1.length <= 80 &&
    typeof location.country === 'string' && location.country.length <= 80 &&
    between(location.latitude, -90, 90) && between(location.longitude, -180, 180)
}

function valid(value: unknown): value is PondAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return Object.keys(v).length === Object.keys(defaultAppearance).length &&
    (v.fps === 30 || v.fps === 60) && (v.style === 'original' || v.style === 'pixel') &&
    (v.season === 'spring' || v.season === 'summer' || v.season === 'autumn' || v.season === 'winter') &&
    (v.weather === 'sunny' || v.weather === 'cloudy' || v.weather === 'rain' || v.weather === 'snow') &&
    validWeatherLocation(v.weatherLocation) &&
    between(v.transparency, 0, 100) && Number.isInteger(v.transparency) &&
    between(v.saturation, 0, 100) && Number.isInteger(v.saturation) && between(v.speed, 0.5, 2) &&
    between(v.rainAmount, 0, 1) && between(v.snowAmount, 0, 1) &&
    [v.night, v.feedMode, v.turtles, v.crabs, v.butterflies, v.frogs, v.paused]
      .every(flag => typeof flag === 'boolean')
}

/**
 * Decode only this version's complete appearance record.
 * @param raw - Local storage entry, or null when absent.
 * @returns A validated appearance, or nothing for a damaged or incompatible value.
 */
export function parseAppearance(raw: string | null): PondAppearance | undefined {
  if (!raw || raw.length > 1024) return
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const source = Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'deviceWeather'))
    // An earlier browser build wrote this transient reading into the city settings.
    if (source.weatherLocation && Number.isFinite(source.temperature)) delete source.temperature
    const saved = { fps: 30, weatherLocation: null, ...source }
    if (valid(saved)) return saved
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}

type State = { value: Readonly<PondAppearance>; issue: 'unavailable' | 'invalid' | undefined }
let current: State | undefined
const listeners = new Set<() => void>()

function decode(raw: string | null): State {
  const value = parseAppearance(raw)
  return { value: value ?? defaultAppearance, issue: !value && raw !== null ? 'invalid' : undefined }
}

function read(): State {
  try {
    return decode(window.localStorage.getItem(key))
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    return { value: defaultAppearance, issue: 'unavailable' }
  }
}

/**
 * Read the pond appearance shared by the graph and its settings.
 * @returns The latest local choice, including tab-only updates when storage is unavailable.
 */
export function pondAppearanceSnapshot(): State {
  return current ??= read()
}

function publish(state: State): void {
  current = state
  for (const listener of listeners) listener()
}

function synchronize(event: StorageEvent): void {
  if (event.key !== key && event.key !== null) return
  try {
    if (event.storageArea !== window.localStorage) return
  } catch (error) {
    if (error instanceof DOMException) return
    throw error
  }
  publish(decode(event.newValue))
}

/**
 * Observe the same changes for React views and the page-local weather subscription.
 * @param listener - Receives changes after the local snapshot has been updated.
 * @returns A disposer for this subscriber.
 */
export function observePondAppearance(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('storage', synchronize)
    if (current?.issue !== 'unavailable') current = read()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('storage', synchronize)
  }
}

/**
 * Subscribe to saved changes across this page and other tabs.
 * @returns The appearance and any recoverable browser-storage problem.
 */
export function usePondAppearance(): State {
  return useSyncExternalStore(observePondAppearance, pondAppearanceSnapshot)
}

/**
 * Keep a requested change in this tab even if the browser refuses persistence.
 * @param value - Complete appearance chosen by the local operator.
 */
export function changeAppearance(value: Readonly<PondAppearance>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    publish({ value, issue: 'unavailable' })
    return
  }
  publish({ value, issue: undefined })
}
