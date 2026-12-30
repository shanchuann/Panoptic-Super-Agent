/** Local, bounded motion in normalized graph coordinates. */
import type { PondFish } from './school.ts'
import type { PondAppearance } from './preference.ts'

/** Only unoccupied water receives these gestures. */
export type WaterGesture = 'wake' | 'tap' | 'hold' | 'scare'

type Swimmer = PondFish & { x: number; y: number; angle: number; phase: number; rush: number }
type Grain = { x: number; y: number; age: number }
type Scene = {
  scale: number
  drop: (x: number, y: number, radius: number, strength: number) => void
  touchSeasons: (x: number, y: number) => boolean
  moonLanternSpot: (x: number, y: number) => boolean
  releaseLantern: (x: number, y: number) => boolean
  summonLure: (x: number, y: number) => void
  startle: (x: number, y: number) => void
}

class Pool {
  width = 1
  height = 1
  scale = 1
  totalEaten = 0
  time = 0
  food: Grain[] = []
  fish: Swimmer[]
  private readonly random: () => number

  constructor(saved: readonly PondFish[], random: () => number) {
    this.random = random
    const start: [number, number, number][] = [[0.27, 0.32, 0.42], [0.72, 0.47, -2.2], [0.36, 0.67, -1.1], [0.79, 0.28, 2.6]]
    this.fish = saved.map((record, i) => {
      const [x, y, angle] = start[i] ?? [0.1 + (i * 0.618 % 1) * 0.75, 0.14 + random() * 0.58, random() * Math.PI * 2]
      return {
        ...record, x: x + (random() - 0.5) * 0.08, y: y + (random() - 0.5) * 0.1,
        angle: angle + (random() - 0.5) * 0.7, phase: random() * 6, rush: 0,
      }
    })
  }

  isWater(x: number, y: number, inset: number) {
    return x >= inset && y >= inset && x < this.width - inset && y < this.height - inset
  }

  feed(x: number, y: number, count = 9) {
    if (!this.isWater(x, y, 0) || this.food.length >= 180 || Math.min(this.width, this.height) < 12) return false
    for (let i = 0; i < count && this.food.length < 180; i++) {
      const offset = () => (this.random() - 0.5) * 36 * this.scale
      this.food.push({ x: Math.max(5, Math.min(this.width - 5, x + offset())),
        y: Math.max(5, Math.min(this.height - 5, y + offset())), age: 0 })
    }
    return true
  }

  scare(x: number, y: number, radius: number, power = 1) {
    for (const f of this.fish) {
      const dx = f.x * this.width - x
      const dy = f.y * this.height - y
      if (Math.hypot(dx, dy) < radius) {
        f.angle = Math.atan2(dy, dx)
        f.rush = power * (f.temper === 'timid' ? 1.6 : 1)
      }
    }
  }

  step(elapsed: number, speed: number) {
    const dt = Math.min(0.05, elapsed) * speed
    if (!dt) return
    this.time += dt
    this.food = this.food.filter(grain => (grain.age += dt) < 30)
    for (const f of this.fish) {
      const x = f.x * this.width
      const y = f.y * this.height
      let nearest = Infinity
      let target: Grain | undefined
      if (f.rush < 0.2) {
        for (const grain of this.food) {
          const d = (grain.x - x) ** 2 + (grain.y - y) ** 2
          if (d < nearest) {
            nearest = d
            target = grain
          }
        }
      }
      let direction = f.angle + Math.sin(f.phase * 0.26) * 0.25
      if (target) {
        direction = Math.atan2(target.y - y, target.x - x)
        if (nearest < (13 * this.scale) ** 2) {
          this.food.splice(this.food.indexOf(target), 1)
          this.totalEaten++
          f.eaten++
          f.size = Math.min(1, f.baseSize + Math.max(0, f.eaten - f.growthBase) * 0.003)
        }
      } else if (!this.isWater(x, y, Math.min(60 * this.scale, this.height / 5, this.width / 5))) {
        direction = Math.atan2(this.height / 2 - y, this.width / 2 - x)
      } else {
        for (const other of this.fish) {
          if (other === f) continue
          const dx = (f.x - other.x) * this.width
          const dy = (f.y - other.y) * this.height
          const distance = dx * dx + dy * dy
          if (distance < (32 * this.scale) ** 2) {
            direction = Math.atan2(dy, dx)
            break
          }
          if (distance < (90 * this.scale) ** 2 && f.temper !== 'loner') direction += Math.sin(other.angle - f.angle) * 0.1
        }
      }
      const turn = direction - f.angle
      f.angle += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, dt * (target ? 12 : 2))
      const pace = (target ? (f.temper === 'greedy' ? 120 : 96) : 26 + Math.sin(f.phase * 0.4) * 10) + f.rush * 118
      f.rush = Math.max(0, f.rush - dt)
      f.phase += dt * (3 + pace / 18)
      const distance = pace * dt * this.scale
      f.x = Math.min(0.999, Math.max(0.001, f.x + Math.cos(f.angle) * distance / this.width))
      f.y = Math.min(0.999, Math.max(0.001, f.y + Math.sin(f.angle) * distance / this.height))
    }
  }
}

/** Build a reproducible, isolated fish school for one canvas.
 * @param seed - Per-view seed for motion only.
 * @param saved - Existing school, copied before simulation.
 * @returns A private school with repeatable initial positions.
 */
export function createSchool(seed: number, saved?: readonly PondFish[]): { pool: Pool; random: () => number } {
  let state = seed
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
  const names = ['锦时', '小满', '丹朱', '听雨'] as const
  const tempers: readonly PondFish['temper'][] = ['greedy', 'timid', 'loner', 'tame']
  const initial = saved?.length ? saved : names.map((name, index): PondFish => ({
    id: 'koi-' + String(index + 1), name, palette: index % 7, temper: tempers[index % tempers.length] ?? 'tame',
    size: 0.72, baseSize: 0.72, growthBase: 0, born: 0, seed: index * 7 + 3, eaten: 0, marks: [],
  }))
  return { pool: new Pool(initial, random), random }
}

function scatter(pool: Pool, scene: Scene, x: number, y: number, random: () => number) {
  let fed = false
  for (let i = 0; i < 4; i++) {
    const theta = random() * Math.PI * 2
    const distance = 14 + random() * 30
    const target = [x + Math.cos(theta) * distance, y + Math.sin(theta) * distance] as const
    if (pool.feed(target[0], target[1], 4)) {
      fed = true
      scene.drop(target[0], target[1], 6 * scene.scale, 0.45)
    }
  }
  return fed
}

/**
 * Dispatch a local gesture without altering the graph's event or camera.
 * @param school - Resident simulation and random stream.
 * @param scene - Current seasonal layout.
 * @param settings - Controls selected in the local browser.
 * @param gesture - A completed tap or hold, a wake, or a secondary press.
 * @param x - Horizontal CSS coordinate within the visible water.
 * @param y - Vertical CSS coordinate within the visible water.
 * @param onFeed - Called once when a gesture adds food to the water.
 */
export function disturbWater(
  school: ReturnType<typeof createSchool>, scene: Scene, settings: PondAppearance,
  gesture: WaterGesture, x: number, y: number, onFeed?: () => void,
): void {
  const { pool } = school
  if (x < 0 || y < 0 || x >= pool.width || y >= pool.height) return
  const scale = scene.scale
  if (gesture === 'wake' || gesture === 'scare') {
    const strong = gesture === 'scare'
    if (strong) scene.startle(x, y)
    scene.drop(x, y, (strong ? 14 : 7) * scale, strong ? 0.8 : 0.3)
    pool.scare(x, y, (strong ? 240 : 88) * scale, strong ? 1.15 : 0.28)
    return
  }
  if (gesture === 'hold' && settings.night && settings.season === 'summer' && settings.butterflies &&
    (settings.weather === 'sunny' || settings.weather === 'cloudy')) {
    scene.summonLure(x, y)
    return
  }
  if (scene.touchSeasons(x, y)) return
  if (settings.night && scene.moonLanternSpot(x, y) && scene.releaseLantern(x, y)) return
  if (!pool.isWater(x, y, 0)) return
  if (gesture === 'hold' && settings.feedMode) {
    if (scatter(pool, scene, x, y, school.random)) onFeed?.()
    return
  }
  scene.startle(x, y)
  const hit = pool.fish.some(f =>
    Math.hypot(f.x * pool.width - x, f.y * pool.height - y) < 23 * f.size * pool.scale)
  if (hit || !settings.feedMode) {
    scene.drop(x, y, 9 * scale, 0.9)
    pool.scare(x, y, 170 * scale)
    return
  }
  const before = pool.food.length
  if (!pool.feed(x, y)) {
    scene.drop(x, y, 10 * scale, 0.55)
    return
  }
  onFeed?.()
  scene.drop(x, y, 7 * scale, 0.5)
  for (let i = before; i < pool.food.length; i++) {
    const grain = pool.food[i]
    if (grain !== undefined) scene.drop(grain.x, grain.y, 3 * scale, 0.22)
  }
}
