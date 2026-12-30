/** Browser-local koi school, feeding tally and saved growth. No project or model data enters this store. */
import { useSyncExternalStore } from 'react'

const key = 'pcs.graph.pond.school.v1'
const nameLimit = 12
const markLimit = 400
const saveLimit = 512 * 1024

/** Temperaments understood by the local simulation. */
export type PondTemper = 'greedy' | 'timid' | 'loner' | 'tame'

/** Stable per-fish record kept between visits. */
export type PondFish = {
  id: string
  name: string
  palette: number
  temper: PondTemper
  size: number
  baseSize: number
  growthBase: number
  born: number
  seed: number
  eaten: number
  marks: { x: number; y: number; r: number; color: string }[]
}

/** Complete browser-local pond save: the school and today's feeding count. */
export type PondSchool = {
  fish: PondFish[]
  daily: { day: string; fed: number }
}

/** Number of selectable coat patterns exposed by the local renderer. */
export const pondPatternCount = 16
/** Hard upper bound for resident fish, including custom fish. */
export const pondFishLimit = 60

const tempers: readonly PondTemper[] = ['greedy', 'timid', 'loner', 'tame']
const starterNames = [
  '锦时', '小满', '丹朱', '听雨', '白露', '金盏', '青禾', '望舒', '知秋', '浮玉', '映月', '点绛',
  '云游', '春水', '琥珀', '松墨', '桃夭', '长安', '涟漪', '拾光', '朝露', '小暑', '如意', '团团',
] as const
const patternSpots = [
  '#cc4a2c', '#c8482c', '#d49a2e', '#1e2727', '#cf3f2b', '#161c1d', '#cb3025', '#e15d25',
  '#e05a24', '#dd852c', '#e1edf0', '#258fbd', '#dc6234', '#e45b35', '#f0c65d', '#e0eeee',
] as const
const patternSeconds: readonly (string | undefined)[] = [
  undefined, '#1d2526', undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, '#172e44', '#3d463a', undefined, undefined, undefined,
]
const markPattern = /^#[0-9a-f]{6}$/i

function lcg(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 4294967296
  }
}

function starter(index: number): PondFish {
  const random = lcg(index * 7 + 3)
  const size = [0.96, 0.79, 0.86, 0.7][index] ?? Math.min(1, 0.62 + random() * 0.4)
  return {
    id: `koi-${index + 1}`, name: starterNames[index % starterNames.length] ?? '锦鲤', palette: index % 7,
    temper: tempers[index % tempers.length] ?? 'tame', size, baseSize: size, growthBase: 0, born: Date.now(),
    seed: Math.floor(random() * 100000), eaten: 0, marks: [],
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function today(): string {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * Local calendar day key for today's feeding tally.
 * @returns The local date as YYYY-MM-DD.
 */
export function todayKey(): string {
  return today()
}

function temper(value: unknown): PondTemper {
  return tempers.includes(value as PondTemper) ? value as PondTemper : 'tame'
}

function seedOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
}

function marksOf(value: unknown): PondFish['marks'] {
  if (!Array.isArray(value)) return []
  const marks: PondFish['marks'] = []
  for (const raw of value.slice(0, markLimit)) {
    const item: unknown = raw
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const mark: Record<string, unknown> = Object.fromEntries(Object.entries(item))
    const x = mark.x; const y = mark.y; const r = mark.r; const color = mark.color
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)
      || typeof r !== 'number' || !Number.isFinite(r) || typeof color !== 'string' || !markPattern.test(color)) continue
    marks.push({ x: clamp(x, -32, 32), y: clamp(y, -16, 16), r: clamp(r, 1, 8), color })
  }
  return marks
}

function parseFish(value: unknown, index: number, used: Set<string>): PondFish | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const fish: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  const rawName = fish.name
  if (typeof rawName !== 'string') return
  const template = starter(index)
  const seed = seedOf(fish.seed, template.seed)
  let id = typeof fish.id === 'string' && fish.id.length > 0 && fish.id.length <= 80 ? fish.id : `koi-${index}-${seed}`
  while (used.has(id)) id += 'x'
  used.add(id)
  const name = rawName.trim().slice(0, nameLimit) || template.name
  const paletteValue = fish.palette
  const palette = typeof paletteValue === 'number' && Number.isInteger(paletteValue) && paletteValue >= 0 && paletteValue < pondPatternCount
    ? paletteValue : template.palette
  const sizeValue = fish.size
  const size = typeof sizeValue === 'number' && Number.isFinite(sizeValue) ? clamp(sizeValue, 0.45, 1) : template.size
  const baseSizeValue = fish.baseSize
  const baseSize = typeof baseSizeValue === 'number' && Number.isFinite(baseSizeValue) ? clamp(baseSizeValue, 0.45, 1) : size
  const growthValue = fish.growthBase
  const bornValue = fish.born
  const eatenValue = fish.eaten
  return {
    id, name, palette, temper: temper(fish.temper), size, baseSize,
    growthBase: typeof growthValue === 'number' && Number.isFinite(growthValue) ? Math.max(0, Math.floor(growthValue)) : 0,
    born: typeof bornValue === 'number' && Number.isFinite(bornValue) ? bornValue : Date.now(),
    seed, eaten: typeof eatenValue === 'number' && Number.isFinite(eatenValue) ? Math.max(0, Math.floor(eatenValue)) : 0,
    marks: marksOf(fish.marks),
  }
}

function parseDaily(value: unknown): PondSchool['daily'] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const daily: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    const day = daily.day
    const fed = daily.fed
    if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
      && typeof fed === 'number' && Number.isFinite(fed) && fed >= 0) {
      return { day, fed: Math.floor(fed) }
    }
  }
  return { day: today(), fed: 0 }
}

/**
 * Decode only this version's complete school record, normalizing recoverable field ranges.
 * @param raw - Local storage entry, or null when absent.
 * @returns A valid school save, or nothing for damaged or incompatible content.
 */
export function parseSchool(raw: string | null): PondSchool | undefined {
  if (!raw || raw.length > saveLimit) return
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const record: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    const list = record.fish
    if (!Array.isArray(list)) return
    const used = new Set<string>()
    const fish: PondFish[] = []
    for (let index = 0; index < Math.min(list.length, pondFishLimit); index++) {
      const parsed = parseFish(list[index], index, used)
      if (parsed) fish.push(parsed)
    }
    return fish.length > 0 ? { fish, daily: parseDaily(record.daily) } : undefined
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}

/**
 * Start with four resident fish, without reading browser or project state.
 * @returns Fresh stable records for the initial school and an empty daily tally.
 */
export function defaultSchool(): PondSchool {
  return { fish: Array.from({ length: 4 }, (_, index) => starter(index)), daily: { day: today(), fed: 0 } }
}

/** Subscribed school state; the revision changes only when rendered fish structure or coats change. */
export type SchoolState = { value: PondSchool; revision: number; issue: 'unavailable' | 'invalid' | undefined }
let current: SchoolState | undefined
const listeners = new Set<() => void>()

function read(): SchoolState {
  try {
    const raw = window.localStorage.getItem(key)
    const value = parseSchool(raw)
    return { value: value ?? defaultSchool(), revision: 0, issue: !value && raw !== null ? 'invalid' : undefined }
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    return { value: defaultSchool(), revision: 0, issue: 'unavailable' }
  }
}

function snapshot(): SchoolState {
  return current ??= read()
}

function publish(state: SchoolState): void {
  current = state
  for (const listener of listeners) listener()
}

function persist(value: PondSchool, revision: number): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    publish({ value, revision, issue: undefined })
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    publish({ value, revision, issue: 'unavailable' })
  }
}

function synchronize(event: StorageEvent): void {
  if (event.key !== key && event.key !== null) return
  try {
    if (event.storageArea !== window.localStorage) return
  } catch (error) {
    if (error instanceof DOMException) return
    throw error
  }
  const value = parseSchool(event.newValue)
  publish({ value: value ?? defaultSchool(), revision: (current?.revision ?? 0) + 1, issue: !value && event.newValue !== null ? 'invalid' : undefined })
}

function subscribe(listener: () => void) {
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
 * Subscribe to the local school and the recoverable browser-storage problem, if any.
 * @returns The current school, its structural revision and any storage issue.
 */
export function usePondSchool(): SchoolState {
  return useSyncExternalStore(subscribe, snapshot)
}

function replaceFish(fish: PondFish[]): void {
  const base = current ?? read()
  persist({ fish, daily: base.value.daily }, base.revision + 1)
}

/**
 * Create one additional fish with an optional name and coat pattern.
 * @param input - Operator-provided name and pattern; omitted values come from the engine.
 * @returns False when the school is full or before any fish can be added.
 */
export function addPondFish(input: { name?: string; palette?: number; size?: number; marks?: PondFish['marks'] } = {}): boolean {
  const base = current ?? read()
  if (base.value.fish.length >= pondFishLimit) return false
  const index = base.value.fish.length
  const template = starter(index)
  const used = new Set(base.value.fish.map(item => item.id))
  let id = `koi-${Date.now().toString(36)}-${index}`
  while (used.has(id)) id += 'x'
  const palette = input.palette !== undefined && Number.isInteger(input.palette) && input.palette >= 0 && input.palette < pondPatternCount
    ? input.palette : Math.floor(Math.random() * pondPatternCount)
  const name = (input.name ?? '').trim().slice(0, nameLimit) || template.name
  const size = input.size ?? Math.min(1, 0.62 + Math.random() * 0.4)
  const fish: PondFish = {
    id, name, palette, temper: template.temper, size, baseSize: size,
    growthBase: 0, born: Date.now(), seed: Math.floor(Math.random() * 100000), eaten: 0,
    marks: input.marks?.map(mark => ({ ...mark })) ?? [],
  }
  replaceFish([...base.value.fish, fish])
  return true
}

/**
 * Rename one resident fish without rebuilding any rendered scene.
 * @param id - Stable fish identifier.
 * @param name - New display name; trimmed to twelve characters, blank names are rejected.
 * @returns True when the stored name changed.
 */
export function renamePondFish(id: string, name: string): boolean {
  const base = current ?? read()
  const next = name.trim().slice(0, nameLimit)
  if (!next || !base.value.fish.some(item => item.id === id && item.name !== next)) return false
  const fish = base.value.fish.map(item => item.id === id ? { ...item, name: next } : item)
  persist({ fish, daily: base.value.daily }, base.revision)
  return true
}

/**
 * Change one fish's coat pattern.
 * @param id - Stable fish identifier.
 * @param palette - Zero-based pattern index from the pinned engine.
 * @returns True when the pattern changed.
 */
export function setPondFishPalette(id: string, palette: number): boolean {
  const base = current ?? read()
  if (!Number.isInteger(palette) || palette < 0 || palette >= pondPatternCount) return false
  if (!base.value.fish.some(item => item.id === id && item.palette !== palette)) return false
  replaceFish(base.value.fish.map(item => item.id === id ? { ...item, palette } : item))
  return true
}

function randomMarks(palette: number): PondFish['marks'] {
  const count = 2 + Math.floor(Math.random() * 4)
  const spot = patternSpots[palette] ?? '#cc4a2c'
  const colors = [spot, patternSeconds[palette] ?? spot]
  return Array.from({ length: count }, (_, index) => ({
    x: -28 + Math.random() * 52, y: -9 + Math.random() * 18, r: 1 + Math.random() * 4,
    color: colors[index % colors.length] ?? spot,
  }))
}

/**
 * Give one fish a new random coat and hand-drawn-style spots.
 * @param id - Stable fish identifier.
 * @returns True when the fish exists and its pattern was refreshed.
 */
export function randomizePondFish(id: string): boolean {
  const base = current ?? read()
  if (!base.value.fish.some(item => item.id === id)) return false
  const palette = Math.floor(Math.random() * pondPatternCount)
  replaceFish(base.value.fish.map(item => item.id === id ? { ...item, palette, marks: randomMarks(palette) } : item))
  return true
}

/**
 * Release one fish while keeping at least one resident.
 * @param id - Stable fish identifier.
 * @returns True when the fish was removed.
 */
export function releasePondFish(id: string): boolean {
  const base = current ?? read()
  if (base.value.fish.length <= 1 || !base.value.fish.some(item => item.id === id)) return false
  replaceFish(base.value.fish.filter(item => item.id !== id))
  return true
}

/** Restore the four starter fish while keeping today's feeding tally. */
export function resetPondSchool(): void {
  replaceFish(defaultSchool().fish)
}

/** Record one completed feeding gesture for today's tally. */
export function recordFeeding(): void {
  const base = current ?? read()
  const day = today()
  const fed = base.value.daily.day === day ? base.value.daily.fed + 1 : 1
  persist({ fish: base.value.fish, daily: { day, fed } }, base.revision)
}

/**
 * Merge live growth and eaten counts from a visible scene into the saved school.
 * @param runtime - Live fish carrying stable identifiers and updated statistics.
 */
export function syncRuntimeFish(
  runtime: readonly { id: string; eaten: number; size: number; baseSize: number; growthBase?: number }[],
): void {
  const base = current ?? read()
  const live = new Map(runtime.map(item => [item.id, item]))
  let changed = false
  const fish = base.value.fish.map((item) => {
    const found = live.get(item.id)
    if (!found) return item
    const growthBase = typeof found.growthBase === 'number' && Number.isFinite(found.growthBase) ? Math.max(0, Math.floor(found.growthBase)) : item.growthBase
    const eaten = Number.isFinite(found.eaten) ? Math.max(0, Math.floor(found.eaten)) : item.eaten
    const size = Number.isFinite(found.size) ? clamp(found.size, 0.45, 1) : item.size
    const baseSize = Number.isFinite(found.baseSize) ? clamp(found.baseSize, 0.45, 1) : item.baseSize
    if (eaten === item.eaten && growthBase === item.growthBase && size === item.size && baseSize === item.baseSize) return item
    changed = true
    return { ...item, eaten, growthBase, size, baseSize }
  })
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- `changed` is set inside the map callback.
  if (!changed) return
  persist({ fish, daily: base.value.daily }, base.revision)
}
