/** Koi stay over the same water as the foreground masks in landscape and portrait orientations. */
import { expect, it, vi } from 'vitest'
import { createSchool, disturbWater } from '../src/client/graph-pond/simulation.ts'
import { defaultAppearance } from '../src/client/graph-pond/preference.ts'
import { defaultSchool } from '../src/client/graph-pond/school.ts'


function layout(width: number, height: number, season: typeof defaultAppearance.season) {
  const school = createSchool(278)
  const { pool } = school
  pool.width = width
  pool.height = height
  pool.scale = Math.min(1.25, Math.max(0.66, Math.min(width, height) / 720))

  pool.step(['spring', 'summer', 'autumn', 'winter'].indexOf(season) / 120, 1)
  return school
}

it.each(['autumn', 'spring', 'winter', 'summer'] as const)('keeps the fish on the %s water map', (season) => {
  for (const [width, height] of [[1360, 790], [1024, 540], [390, 680], [320, 145]] as const) {
    const { pool } = layout(width, height, season)
    expect(pool.fish).toHaveLength(4)
    expect(new Set(pool.fish.map(f => f.palette)).size).toBe(4)
    const directions = new Set<number>()
    let outside = 0
    for (let n = 0; n < 160; n++) {
      if (n % 60 === 0) pool.feed(width / 2, height / 2)
      pool.step(1 / 30, 1)
      for (const f of pool.fish) {
        if (!Number.isFinite(f.angle) || !pool.isWater(f.x * width, f.y * height, 0)) outside++
        directions.add((Math.cos(f.angle) > 0 ? 2 : 0) + (Math.sin(f.angle) > 0 ? 1 : 0))
      }
    }
    expect(outside).toBe(0)
    expect(directions.size).toBe(4)
  }
}, 15_000)

function sample() {
  const school = layout(1280, 720, 'autumn')
  const scene = {
    scale: 1, look: {}, events: [], calm: false, setSeason: vi.fn(), update: vi.fn(), layout: vi.fn(), draw: vi.fn(),
    setLook: vi.fn(), glimmer: vi.fn(), startle: vi.fn(), disturbFlies: vi.fn(), drop: vi.fn(),
    touchSeasons: vi.fn(() => false), moonLanternSpot: vi.fn(() => false), releaseLantern: vi.fn(() => true),
    summonLure: vi.fn(),
  }
  return { school, scene }
}

it('uses one gesture for each tap, with the moon, flower and fish taking precedence over food', () => {
  const { school, scene } = sample()
  const { pool } = school
  const fish = pool.fish[0]!
  const scare = vi.spyOn(pool, 'scare')
  disturbWater(school, scene, defaultAppearance, 'tap', fish.x * pool.width, fish.y * pool.height)
  expect(scare).toHaveBeenCalledTimes(1)
  pool.fish.length = 0
  const at = { x: 600, y: 390 }
  const tap = (patch: Partial<typeof defaultAppearance>) => {
    disturbWater(school, scene, { ...defaultAppearance, ...patch }, 'tap', at.x, at.y)
  }
  scene.touchSeasons.mockReturnValueOnce(true)
  tap({})
  scene.moonLanternSpot.mockReturnValueOnce(true)
  tap({ night: true })
  expect(scene.releaseLantern).toHaveBeenCalledTimes(1)
  tap({ feedMode: false })
  expect(scare).toHaveBeenCalledTimes(2)
  expect(pool.food).toHaveLength(0)
  tap({})
  expect(pool.food).toHaveLength(9)
  expect(pool.food.every(grain => pool.isWater(grain.x, grain.y, 4))).toBe(true)
})

it('does not feed for a wake, a secondary press, an out-of-bounds tap or a firefly lure', () => {
  const { school, scene } = sample()
  const { pool } = school
  for (const gesture of ['wake', 'scare'] as const) disturbWater(school, scene, defaultAppearance, gesture, 600, 390)
  expect(scene.drop).toHaveBeenCalledTimes(2)
  disturbWater(school, scene, defaultAppearance, 'tap', -1, 400)
  disturbWater(school, scene, defaultAppearance, 'tap', 600, 721)
  disturbWater(school, scene, { ...defaultAppearance, season: 'summer', night: true }, 'hold', 600, 390)
  expect(scene.summonLure).toHaveBeenCalledTimes(1)
  expect(pool.food).toHaveLength(0)
  disturbWater(school, scene, defaultAppearance, 'hold', 600, 390)
  expect(pool.food).toHaveLength(16)
})

it('consumes a grain once across an entire school and ages delayed frames by at most 50 ms', () => {
  const { pool } = layout(1200, 700, 'autumn')
  expect(pool.feed(600, 350, 1)).toBe(true)
  pool.step(60, 1)
  const before = pool.totalEaten
  expect(pool.food.length + before).toBe(1)
  for (let n = 0; n < 500; n++) pool.step(1 / 30, 1)
  expect(pool.totalEaten).toBe(1)
  expect(pool.fish.reduce((n, f) => n + f.eaten, 0)).toBe(1)
  expect(pool.food).toHaveLength(0)
})

it('restores a saved school and notifies each successful feeding gesture exactly once', () => {
  const saved = defaultSchool().fish.slice(0, 2)
  const school = createSchool(99, saved)
  const { pool } = school
  expect(pool.fish.map(fish => fish.name)).toEqual(saved.map(fish => fish.name))
  expect(pool.fish.map(fish => fish.palette)).toEqual(saved.map(fish => fish.palette))
  pool.width = 1200
  pool.height = 700
  pool.scale = 1

  const scene = {
    scale: 1, look: {}, events: [], calm: false, setSeason: vi.fn(), update: vi.fn(), layout: vi.fn(), draw: vi.fn(),
    setLook: vi.fn(), glimmer: vi.fn(), startle: vi.fn(), disturbFlies: vi.fn(), drop: vi.fn(),
    touchSeasons: vi.fn(() => false), moonLanternSpot: vi.fn(() => false), releaseLantern: vi.fn(() => true),
    summonLure: vi.fn(),
  }
  let fed = 0
  disturbWater(school, scene, defaultAppearance, 'tap', 600, 390, () => { fed++ })
  expect(fed).toBe(1)
  disturbWater(school, scene, defaultAppearance, 'wake', 600, 390, () => { fed++ })
  expect(fed).toBe(1)
  for (const fish of pool.fish) { fish.x = 0.05; fish.y = 0.05 }
  disturbWater(school, scene, defaultAppearance, 'hold', 600, 390, () => { fed++ })
  expect(fed).toBe(2)
  disturbWater(school, scene, { ...defaultAppearance, feedMode: false }, 'hold', 600, 390, () => { fed++ })
  expect(fed).toBe(2)
})
