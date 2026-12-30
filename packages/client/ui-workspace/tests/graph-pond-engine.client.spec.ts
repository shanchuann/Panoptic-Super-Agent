/** Exercise the local engine without the desktop entry, browser storage or remote services. */
import { expect, it } from 'vitest'
import { createSchool } from '../src/client/graph-pond/simulation.ts'

it('isolates schools by scene without global registrations', () => {
  const first = createSchool(8).pool
  const next = createSchool(8).pool
  expect(first.fish.map(f => f.x)).toEqual(next.fish.map(f => f.x))
  expect(first.fish[0]).not.toBe(next.fish[0])
  for (const name of ['PondCore', 'PondScene', 'PondArt', 'PondGL', 'PondAudio']) expect(name in globalThis).toBe(false)
})

it('bounds uneaten food and expires it even with no fish nearby', () => {
  const { pool } = createSchool(5)
  pool.width = 1000
  pool.height = 620
  pool.fish.length = 0
  expect(pool.feed(-1, 100)).toBe(false)
  expect(pool.feed(500, 305)).toBe(true)
  expect(pool.food).toHaveLength(9)
  for (let n = 0; n < 80; n++) pool.feed(500, 305)
  expect(pool.food).toHaveLength(180)
  expect(pool.feed(500, 305)).toBe(false)
  for (let n = 0; n < 1110; n++) pool.step(1 / 30, 1)
  expect(pool.food).toHaveLength(0)
})
