/** One lazy canvas per mounted graph or settings preview. */
import { habitat } from './paint.ts'
import { createSchool, disturbWater } from './simulation.ts'
import type { PondFish } from './school.ts'
import type { WaterGesture } from './simulation.ts'
import type { PondAppearance } from './preference.ts'

/** Callbacks owned by the main bundle so this lazy scene never imports browser storage. */
export type PondSceneHooks = {
  feeding: () => void
  stats: (fish: readonly { id: string; eaten: number; size: number; baseSize: number; growthBase?: number }[]) => void
}

/** Mounted lazy scene owned by one graph or preview attachment. */
export type PondSceneHandle = {
  layers: HTMLCanvasElement[]
  kind: 'webgl2' | '2d'
  dispose: () => void
  input: (gesture: WaterGesture, x: number, y: number) => void
  frame: (settings: PondAppearance, width: number, height: number, delta: number, reduced: boolean) => void
}

function seedValue(label: string) {
  let hash = 2166136261
  for (const char of label) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return hash >>> 0
}

/** Mount the pixel scene without loading remote images or upstream modules.
 * @param seed - Browser-local workspace label.
 * @param season - Initial scene season.
 * @param signal - Cancel a superseded mount.
 * @param force2D - The pixel renderer always uses 2D.
 * @param onLoss - Owner callback for graphics failure.
 * @param savedFish - Private copy of the active school.
 * @param hooks - Persist successful feeding and growth updates.
 * @returns A detached transparent canvas and its lifecycle.
 */
export function loadScene(
  seed: string, season: PondAppearance['season'], signal: AbortSignal, force2D: boolean, onLoss: () => void,
  savedFish?: readonly PondFish[], hooks?: PondSceneHooks,
): Promise<PondSceneHandle> {
  signal.throwIfAborted()
  const contextOptions = { alpha: true, willReadFrequently: force2D }
  const school = createSchool(seedValue(seed + season), savedFish)
  const { pool } = school
  const canvas = document.createElement('canvas')
  canvas.dataset.pondWorld = '2d'
  const ctx = canvas.getContext('2d', contextOptions)
  if (!(ctx instanceof CanvasRenderingContext2D)) return Promise.reject(new Error('Canvas unavailable'))
  canvas.addEventListener('contextlost', onLoss)
  const { paint, scene } = habitat(pool, ctx)
  let current: PondAppearance | undefined
  return Promise.resolve<PondSceneHandle>({
    layers: [canvas], kind: '2d',
    frame(settings, width, height, elapsed, reduced) {
      current = settings
      const ratio = settings.style === 'pixel' ? 0.4 : 0.8
      const columns = Math.max(1, Math.round(width * ratio))
      const rows = Math.max(1, Math.round(height * ratio))
      if (canvas.width !== columns || canvas.height !== rows) {
        canvas.width = columns
        canvas.height = rows
        for (const grain of pool.food) {
          grain.x *= width / pool.width
          grain.y *= height / pool.height
        }
      }
      pool.width = width
      pool.height = height
      pool.scale = Math.min(1.25, Math.max(0.65, Math.min(width, height) / 650))
      const before = pool.totalEaten
      if (!reduced && !settings.paused) pool.step(elapsed, settings.speed)
      if (before !== pool.totalEaten) hooks?.stats(pool.fish)
      paint(settings)
    },
    input(gesture, x, y) {
      if (current) disturbWater(school, scene, current, gesture, x, y, hooks?.feeding)
    },
    dispose() {
      canvas.removeEventListener('contextlost', onLoss)
      canvas.width = canvas.height = 0
    },
  })
}
