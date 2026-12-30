// @vitest-environment jsdom
/** Browser-only pond preferences and their independent settings page. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { graphEn } from '../src/client/project-graph-locales.ts'
import { PondSettings } from '../src/client/graph-pond/PondSettings.tsx'
import { defaultAppearance, parseAppearance } from '../src/client/graph-pond/preference.ts'
import {
  addPondFish, defaultSchool, parseSchool, releasePondFish, syncRuntimeFish,
} from '../src/client/graph-pond/school.ts'

const t = makeTranslate(graphEn)
const key = 'pcs.graph.pond.v1'
const schoolKey = 'pcs.graph.pond.school.v1'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem(key)
  localStorage.removeItem(schoolKey)
})

it('keeps a black and white autumn view by default and rejects foreign or malformed settings', () => {
  expect(defaultAppearance).toMatchObject({ season: 'autumn', saturation: 0, style: 'pixel' })
  expect(defaultAppearance.transparency).toBeGreaterThanOrEqual(60)
  for (const input of ['{', 'null', '0', '[]', '{"season":"winter"}']) expect(parseAppearance(input)).toBeUndefined()
  for (const patch of [{ season: 'other' }, { transparency: -1 }, { saturation: 101 }, { style: 'side' },
    { speed: 100 }, { rainAmount: null }, { feedMode: 'yes' }, { host: 'ignored' }, { night: 1 }]) {
    expect(parseAppearance(JSON.stringify({ ...defaultAppearance, ...patch }))).toBeUndefined()
  }
  expect(parseAppearance(JSON.stringify({ ...defaultAppearance, saturation: 100, transparency: 0 })))
    .toEqual({ ...defaultAppearance, saturation: 100, transparency: 0 })
})

const weatherLocation = { name: 'Seattle', admin1: '', country: '', latitude: 47.6, longitude: -122.3 }

it('recovers saved city preferences containing a legacy temperature without retaining the reading', () => {
  const value = { ...defaultAppearance, weatherLocation, transparency: 38 }
  expect(parseAppearance(JSON.stringify({ ...value, temperature: 7.5 }))).toEqual(value)
  expect(parseAppearance(JSON.stringify({ ...value, temperature: 'broken' }))).toBeUndefined()
})

it('keeps edits made during weather sync and ignores stale forecasts after manual selection', async () => {
  localStorage.setItem(key, JSON.stringify({ ...defaultAppearance, weatherLocation }))
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const forecast = () => new Response(JSON.stringify({
    current: { weather_code: 61, precipitation: 1, snowfall: 0, is_day: 1, temperature_2m: 6 },
  }))
  const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  vi.stubGlobal('fetch', fetcher)
  render(<PondSettings t={t} />)
  fireEvent.change(screen.getByRole('slider', { name: 'Saturation' }), { target: { value: '63' } })
  await act(async () => { first.resolve(forecast()) })
  expect(parseAppearance(localStorage.getItem(key))).toMatchObject({ weather: 'rain', saturation: 63, weatherLocation })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh city weather' }))
  fireEvent.click(screen.getByRole('button', { name: 'Sunny' }))
  await act(async () => { second.resolve(forecast()) })
  expect(parseAppearance(localStorage.getItem(key))).toMatchObject({ weather: 'sunny', weatherLocation: null, saturation: 63 })
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('shares refreshes across views, suspends when hidden and forgets a disconnected city', async () => {
  vi.useFakeTimers()
  try {
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      current: { weather_code: 81, precipitation: 6, snowfall: 0, is_day: 1, temperature_2m: 8 },
    }))))
    vi.stubGlobal('fetch', fetcher)
    localStorage.setItem(key, JSON.stringify({ ...defaultAppearance, weatherLocation }))
    const first = render(<PondSettings t={t} />)
    const second = render(<PondSettings t={t} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(fetcher).toHaveBeenCalledTimes(1)
    first.unmount()
    visible.mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(16 * 60_000) })
    expect(fetcher).toHaveBeenCalledTimes(1)
    visible.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve() })
    expect(fetcher).toHaveBeenCalledTimes(2)
    fireEvent.click(within(second.container).getByRole('button', { name: 'Stop syncing' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(16 * 60_000) })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(parseAppearance(localStorage.getItem(key))?.weatherLocation).toBeNull()
    second.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('changes opacity independently of saturation and keeps the drawing style on reload', () => {
  const view = render(<PondSettings t={t} />)
  const range = (name: string) => screen.getByRole<HTMLInputElement>('slider', { name })
  const initial = range('Transparency').value
  fireEvent.change(range('Saturation'), { target: { value: '63' } })
  expect(range('Transparency').value).toBe(initial)
  fireEvent.change(range('Transparency'), { target: { value: '22' } })
  fireEvent.click(screen.getByRole('button', { name: 'Pixel art' }))
  expect(parseAppearance(localStorage.getItem(key))).toMatchObject({ saturation: 63, transparency: 22, style: 'pixel' })
  view.unmount()
  render(<PondSettings t={t} />)
  expect(screen.getByRole('button', { name: 'Pixel art' }).getAttribute('aria-pressed')).toBe('true')
  expect(range('Saturation').value).toBe('63')
  expect(range('Transparency').value).toBe('22')
  fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
  expect(range('Transparency').value).toBe(initial)
  expect(range('Saturation').value).toBe('0')
  expect(screen.getByRole('button', { name: 'Pixel art' }).getAttribute('aria-pressed')).toBe('true')
})

it('restores the full color display preset and the original low-contrast pixel preset', () => {
  render(<PondSettings t={t} />)
  const range = (label: string) => screen.getByRole<HTMLInputElement>('slider', { name: label })
  fireEvent.click(screen.getByRole('button', { name: 'Full color' }))
  expect(range('Transparency').value).toBe('0')
  expect(range('Saturation').value).toBe('100')
  expect(parseAppearance(localStorage.getItem(key))).toMatchObject({ style: 'original', transparency: 0, saturation: 100 })
  fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
  expect(range('Transparency').value).toBe('66')
  expect(range('Saturation').value).toBe('0')
  expect(parseAppearance(localStorage.getItem(key))).toMatchObject({ style: 'pixel', transparency: 66, saturation: 0 })
})

it('reflects other tabs, ignores unrelated changes and names a tab-only change if storage fails', () => {
  render(<PondSettings t={t} />)
  const slider = screen.getByRole('slider', { name: 'Saturation' }) as HTMLInputElement
  const updated = JSON.stringify({ ...defaultAppearance, saturation: 75 })
  const sync = (changed: string, value: string | null) => {
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: changed, newValue: value, storageArea: localStorage })) })
  }
  sync('other', updated)
  expect(slider.value).toBe('0')
  sync(key, updated)
  expect(slider.value).toBe('75')
  sync(key, null)
  expect(slider.value).toBe('0')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError') })
  fireEvent.change(slider, { target: { value: '41' } })
  expect(slider.value).toBe('41')
  expect(screen.getByText(/only in this tab/i)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
  expect(screen.queryByText(/only in this tab/i)).toBeNull()
})

it('adds, names, recolors and saves koi across reloads, then ranks eaten counts', () => {
  const view = render(<PondSettings t={t} />)
  expect(screen.getByText('4 of 60 fish')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Fish name'), { target: { value: '小鲤' } })
  fireEvent.change(screen.getByLabelText('Pattern'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add koi' }))
  expect(screen.getByText('5 of 60 fish')).toBeTruthy()
  const added = screen.getByLabelText('Name of 小鲤') as HTMLInputElement
  fireEvent.change(added, { target: { value: '阿金' } })
  fireEvent.blur(added)
  expect(screen.getByLabelText('Name of 阿金')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Pattern of 阿金'), { target: { value: '5' } })
  const saved = parseSchool(localStorage.getItem(schoolKey))!
  expect(saved.fish).toHaveLength(5)
  const gold = saved.fish.find(fish => fish.name === '阿金')!
  expect(gold.palette).toBe(5)
  expect(defaultSchool().fish[0]!.name).toBe('锦时')
  fireEvent.click(screen.getByRole('button', { name: 'Randomize 阿金 pattern' }))
  const afterRandom = parseSchool(localStorage.getItem(schoolKey))!.fish.find(fish => fish.name === '阿金')!
  expect(afterRandom.palette).toBeGreaterThanOrEqual(0)
  expect(afterRandom.palette).toBeLessThan(16)
  view.unmount()
  const live = parseSchool(localStorage.getItem(schoolKey))!
  const goldId = live.fish.find(fish => fish.name === '阿金')!.id
  syncRuntimeFish(live.fish.map(fish => ({ id: fish.id, eaten: fish.id === goldId ? 9 : 0, size: fish.size, baseSize: fish.baseSize })))
  render(<PondSettings t={t} />)
  expect(screen.getByLabelText<HTMLInputElement>('Name of 阿金').value).toBe('阿金')
  expect(screen.getByText('5 of 60 fish')).toBeTruthy()
  const board = screen.getByRole('list', { name: 'Food leaderboard' })
  expect(within(board).getByText('Ate 9')).toBeTruthy()
  expect(within(board).getByText('#1: 阿金')).toBeTruthy()
})

it('confirms release, keeps one fish and requires confirmation to restore the school', () => {
  render(<PondSettings t={t} />)
  const first = defaultSchool().fish[0]!
  fireEvent.click(screen.getByRole('button', { name: 'Release ' + first.name }))
  expect(screen.queryByLabelText('Name of ' + first.name)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel releasing ' + first.name }))
  expect(screen.getByRole('button', { name: 'Release ' + first.name })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Release ' + first.name }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm releasing ' + first.name }))
  expect(screen.getByText('3 of 60 fish')).toBeTruthy()
  const remaining = parseSchool(localStorage.getItem(schoolKey))!.fish
  let removed = 0
  let kept = true
  act(() => {
    for (const fish of remaining.slice(1)) if (releasePondFish(fish.id)) removed++
    kept = releasePondFish(remaining[0]!.id)
  })
  expect(removed).toBe(remaining.length - 1)
  expect(kept).toBe(false)
  expect(screen.getByText('Keep at least one fish.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Restore initial school' }))
  expect(screen.getByText(/Restore the 4 initial koi/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel restore' }))
  expect(screen.getByText('1 of 60 fish')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Restore initial school' }))
  fireEvent.click(screen.getByRole('button', { name: 'Restore school' }))
  expect(screen.getByText('4 of 60 fish')).toBeTruthy()
})

it('retains every member of an older 24-fish save including their growth and custom names', () => {
  const saved = defaultSchool()
  saved.fish = Array.from({ length: 24 }, (_, i) => ({
    ...saved.fish[i % 4]!, name: 'Koi ' + String(i), id: 'kept-' + String(i), palette: i % 16, eaten: i,
  }))
  saved.daily.fed = 6
  const restored = parseSchool(JSON.stringify(saved))!
  expect(restored.fish.map(f => [f.id, f.name, f.palette, f.eaten]))
    .toEqual(saved.fish.map(f => [f.id, f.name, f.palette, f.eaten]))
  expect(restored.daily).toEqual(saved.daily)
})

it('normalizes damaged fish records, enforces the school limit and reports storage failures', () => {
  expect(parseSchool('{')).toBeUndefined()
  expect(parseSchool('null')).toBeUndefined()
  expect(parseSchool('[]')).toBeUndefined()
  expect(parseSchool(JSON.stringify({ fish: [] }))).toBeUndefined()
  const normalized = parseSchool(JSON.stringify({
    fish: [{ name: '  a  ', palette: 999, size: 9, baseSize: -2, marks: [{ x: 99, y: 0, r: 1, color: '#ffffff' }, { x: 0, y: 0, r: 1, color: 'red' }] }],
    daily: { day: '2026-01-02', fed: 3.7 },
  }))!
  expect(normalized.fish[0]).toMatchObject({ name: 'a', palette: 0, size: 1, baseSize: 0.45 })
  expect(normalized.fish[0]!.marks).toEqual([{ x: 32, y: 0, r: 1, color: '#ffffff' }])
  expect(normalized.daily).toEqual({ day: '2026-01-02', fed: 3 })
  render(<PondSettings t={t} />)
  for (let index = 0; index < 56; index++) {
    fireEvent.click(screen.getByRole('button', { name: 'Add koi' }))
  }
  expect(screen.getByText('60 of 60 fish')).toBeTruthy()
  expect(screen.getByText('The school is full. Release a fish before adding another.')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add koi' }).disabled).toBe(true)
  expect(addPondFish()).toBe(false)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError') })
  act(() => { releasePondFish(parseSchool(localStorage.getItem(schoolKey))!.fish[0]!.id) })
  expect(screen.getByText('59 of 60 fish')).toBeTruthy()
  expect(screen.getByText('Changes apply only in this tab. Browser storage is unavailable.')).toBeTruthy()
}, 15000)

it('restores legacy preferences and stores the selected frame budget', () => {
  const { fps, ...legacy } = defaultAppearance
  expect(parseAppearance(JSON.stringify(legacy))).toEqual(defaultAppearance)
  expect(fps).toBe(30)
  expect(parseAppearance(JSON.stringify({ ...legacy, fps: 90 }))).toBeUndefined()
  render(<PondSettings t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '60 FPS' }))
  expect(parseAppearance(localStorage.getItem(key))?.fps).toBe(60)
})

it('saves the chosen body size and keyboard brush without touching existing fish', () => {
  render(<PondSettings t={t} />)
  fireEvent.change(screen.getByRole('slider', { name: 'Koi size' }), { target: { value: '65' } })
  const brush = screen.getByRole('button', { name: 'Paint a spot' })
  fireEvent.pointerDown(brush, { pointerId: 1, button: 0, clientX: 80, clientY: 25 })
  expect(brush.getAttribute('aria-label')).toBe('Paint a spot')
  fireEvent.click(brush)
  fireEvent.click(screen.getByRole('button', { name: 'Add koi' }))
  const last = parseSchool(localStorage.getItem(schoolKey))?.fish.at(-1)
  expect(last?.baseSize).toBe(0.65)
  expect(last?.marks).toHaveLength(1)
})
