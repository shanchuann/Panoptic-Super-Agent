/** Transparent habitat. All cell positions use CSS pixels until the last drawing step. */
import { garden } from './garden.ts'
import { drawKoi } from './sprites.ts'
import type { createSchool } from './simulation.ts'
import type { PondAppearance } from './preference.ts'

type Point = { x: number; y: number; at: number }
const lotus = [[0.13, 0.26], [0.83, 0.67], [0.76, 0.16]] as const
const colors = {
  spring: ['#78ad8a', '#eb8d9b'], summer: ['#418e83', '#dc647f'],
  autumn: ['#888f61', '#db8540'], winter: ['#889fab', '#b6dce9'],
} as const

type Pool = ReturnType<typeof createSchool>['pool']

/**
 * Paint the transparent habitat and advance the local ripple effects.
 * @param pool - Live school with positions in the current viewport.
 * @param ctx - Transparent scene surface.
 * @returns Local interactions and a frame painter for this mount.
 */
export function habitat(pool: Pool, ctx: CanvasRenderingContext2D): {
  scene: {
    readonly scale: number
    drop: (x: number, y: number, radius: number, strength: number) => void
    summonLure: (x: number, y: number) => void
    startle: (x: number, y: number) => void
    touchSeasons: (x: number, y: number) => boolean
    moonLanternSpot: (x: number, y: number) => boolean
    releaseLantern: (x: number, y: number) => boolean
  }
  paint: (settings: PondAppearance) => void
} {
  let bed: HTMLCanvasElement | undefined
  let mood = ''
  let waves: (Point & { radius: number; power: number })[] = []
  let lights: Point[] = []
  let lure: Point | undefined
  let retreat = -10
  let bloom = -10
  const scene = {
    get scale() { return pool.scale },
    drop(x: number, y: number, radius: number, power: number) {
      waves.push({ x, y, radius, power, at: pool.time })
      if (waves.length > 32) waves.shift()
    },
    summonLure(x: number, y: number) { lure = { x, y, at: pool.time } },
    startle(x: number, y: number) {
      if (Math.hypot(x - pool.width * 0.18, y - pool.height * 0.63) < 70) retreat = pool.time
    },
    touchSeasons(x: number, y: number) {
      if (!lotus.some(([u, v]) => Math.hypot(x - u * pool.width, y - v * pool.height) < 20 * pool.scale)) return false
      bloom = pool.time
      scene.drop(x, y, 9, 0.9)
      return true
    },
    moonLanternSpot(x: number, y: number) {
      return Math.hypot(x - pool.width * 0.64, y - pool.height * 0.23) < 28
    },
    releaseLantern(x: number, y: number) {
      lights = [...lights.slice(-7), { x, y, at: pool.time }]
      return true
    },
  }

  function paint(settings: PondAppearance) {
    const { width: w, height: h, time: t, scale } = pool
    const ratio = ctx.canvas.width / w
    const { season, night, weather } = settings
    const [leaf, petal] = colors[season]
    const ink = night ? '#91bed4' : '#446c7b'
    const unit = Math.max(1, Math.round(2.5 * ratio * scale))
    const cell = unit / ratio
    const pixel = (x: number, y: number, color: string, a = 1, b = 1) => {
      ctx.fillStyle = color
      ctx.fillRect(Math.round(x * ratio), Math.round(y * ratio), a * unit, b * unit)
    }
    const ring = (x: number, y: number, r: number, alpha: number) => {
      ctx.globalAlpha = alpha
      for (let i = 0; i < 40; i++) {
        const a = i * Math.PI / 20
        pixel(x + Math.round(r * Math.cos(a) / cell) * cell, y + Math.round(r * Math.sin(a) / cell) * cell, ink)
      }
    }
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    const key = season + String(night)
    if (!bed || bed.width !== ctx.canvas.width || bed.height !== ctx.canvas.height || key !== mood) {
      bed = garden(ctx.canvas.width, ctx.canvas.height, season, night)
      mood = key
    }
    ctx.drawImage(bed, 0, 0)
    for (let i = 0; i < 65; i++) {
      const x = (0.5 + (i % 2 ? 1 : -1) * (0.2 + 0.31 * ((i * 0.38197) % 1))) * w
      const y = ((i * 0.6711) % 1) * h
      const swell = t * 0.65 + i * 4
      ctx.globalAlpha = 0.12 + 0.1 * Math.cos(swell)
      for (let j = -5; j < 6; j++) {
        const crest = Math.sin(j * 0.42 + swell) * 1.7 + j * Math.sin(i) * 0.3
        pixel(x + j * 1.5 * cell, y + Math.round(crest) * cell, night ? '#94cfeb' : '#30878e', 2)
      }
    }
    for (let i = 0; i < 28; i++) {
      const x = w * ((i * 0.618) % 1) + 10 * Math.sin(t * 0.33 + i)
      const y = h * ((i * 0.413) % 1) + 5 * Math.cos(t * 0.42 + i)
      ctx.globalAlpha = 0.3 + 0.15 * Math.sin(t + i)
      pixel(x, y, ink, 3 + i % 4)
      pixel(x + 4 * cell, y - 2 * cell, ink, 2)
    }
    if (night) {
      const phase = ((Date.now() / 86400000 - 10962.76) / 29.53059) % 1
      for (let i = -8; i <= 8; i++) {
        const span = Math.sqrt(64 - i * i)
        const light = Math.round(span * (1 - Math.cos(phase * 2 * Math.PI)))
        ctx.globalAlpha = 0.78
        pixel(w * 0.64 + ((phase < 0.5 ? span - light : -span) + Math.sin(i + t)) * cell, h * 0.23 + i * cell, '#ebbb63', light)
      }
      lights = lights.filter(l => t - l.at < 7)
      for (const l of lights) pixel(l.x + 12 * Math.sin(t), l.y - (t - l.at) * 32, '#fd9e50', 4, 6)
    }
    for (const f of pool.fish) {
      const x = f.x * w
      const y = f.y * h
      ctx.globalAlpha = 0.18
      for (let k = -7; k <= 5; k++) {
        const length = k * cell * f.size * 1.5
        pixel(x + Math.cos(f.angle) * length + cell, y + Math.sin(f.angle) * length + 3 * cell, ink, 4, 3)
      }
      ctx.globalAlpha = 0.8 + 0.19 * Math.sin(f.phase * 0.14)
      drawKoi(ctx, f, f.x * ctx.canvas.width, f.y * ctx.canvas.height, f.angle, f.phase, 3.65 * ratio * f.size * scale)
    }
    ctx.globalAlpha = 1
    for (const grain of pool.food) pixel(grain.x, grain.y, '#b9672e', 2, 2)
    const stamp = (x: number, y: number, rows: string[], color: string) => {
      for (const [j, row] of rows.entries()) {
        for (const [i, mark] of row.split('').entries()) {
          if (mark !== ' ') pixel(x + (i - row.length / 2) * cell, y + (j - rows.length / 2) * cell, mark === '#' ? ink : color)
        }
      }
    }
    if (settings.turtles) {
      const x = (0.32 + Math.sin(t * 0.08) * 0.18) * w
      const y = (0.71 + Math.sin(t * 0.18) * 0.08) * h
      stamp(x, y, ['   ##   ', '# #### #', ' #****# ', ' #*##*# ', ' #****# ', '  ####  ', ' #    # '], leaf)
      if (t % 9 < 1) ring(x, y, 24 * (t % 9), 1 - t % 9)
    }
    waves = waves.filter(wave => t - wave.at < 1.4)
    for (const wave of waves) {
      const age = t - wave.at
      ring(wave.x, wave.y, wave.radius + age * 45, wave.power * (1 - age / 1.4))
    }
    for (let i = 0; i < (season === 'winter' ? 7 : 28); i++) {
      let x = w * ((i * 0.371 + 0.04) % 1) + 24 * Math.sin(i + t * 0.12)
      let y = h * ((i * 0.727 + 0.12) % 1) + 10 * Math.sin(i + t * 0.27)
      for (const wave of waves) {
        const d = Math.hypot(x - wave.x, y - wave.y)
        if (d < 80) {
          const push = Math.sin((t - wave.at) * Math.PI / 1.4) * wave.power * 0.33
          x += (x - wave.x) * push
          y += (y - wave.y) * push
        }
      }
      ctx.globalAlpha = 0.48 + (i % 4) * 0.1
      if (season === 'autumn' && i % 3 === 0) {
        stamp(x, y, ['   *   ', ' * * * ', ' ***** ', '  ***  ', '*******', ' * # * ', '  #    '], i % 2 ? petal : '#bc513a')
      } else {
        stamp(x, y, i % 2 ? [' **', '** ', '#  '] : ['*  ', ' **'], season === 'summer' ? leaf : petal)
      }
    }
    for (const [u, v] of lotus) {
      const x = u * w
      const y = v * h + 2 * Math.sin(t + u * 10)
      for (let i = 0; i < 3; i++) {
        const r = 10 - i * 2
        ctx.globalAlpha = 0.66 - i * 0.1
        for (let j = -r; j <= r; j++) {
          const span = Math.round(Math.sqrt(r * r - j * j))
          const cut = Math.abs(j) < 3 ? Math.max(0, span - Math.abs(j) * 3) : 0
          pixel(x - (span + i * 8) * cell, y + (j + i % 2 * 10) * cell,
            season === 'winter' || (weather === 'snow' && j < -3) ? '#aec3d1' : leaf, 2 * span + 1 - cut)
        }
      }
      ctx.globalAlpha = 0.95
      if (season !== 'winter') {
        stamp(x, y, ['     *     ', ' *  ***  * ', ' ** *** ** ', '  *******  ', '****###****', ' ********* ', '   *****   '], petal)
        stamp(x, y, ['  *   *  ', '   * *   ', '    *    ', ' **   ** ', '   ***   '], '#ffecc0')
        pixel(x - cell, y, '#e99932', 2, 2)
      }
      if (t - bloom < 2) ring(x, y, 9 + (t - bloom) * 18, 0.5)
      if (weather === 'rain') pixel(x + 3 * cell, y - cell, '#c7efff', 2)
    }
    ctx.globalAlpha = 0.92
    if (settings.crabs && weather !== 'snow' && t - retreat > 5) {
      stamp(w * 0.18 + Math.sin(t) * 10, h * 0.63, ['** # # **', ' ****** ', '#******#', ' #    # '], '#cc603a')
    }
    if (settings.frogs && season !== 'winter') stamp(w * 0.83, h * 0.68, ['#* *#', '*****', ' *** ', '*   *'], '#75a752')
    if (settings.butterflies && season !== 'winter' && (weather === 'sunny' || weather === 'cloudy')) {
      if (night && season === 'summer') {
        for (let i = 0; i < 22; i++) {
          ctx.globalAlpha = 0.55 + 0.44 * Math.sin(i + 2 * t)
          const near = lure && t - lure.at < 5 ? lure : undefined
          pixel((near?.x ?? w * (i / 22)) + Math.sin(t + i) * 36,
            (near?.y ?? h * ((i * 0.37) % 1)) + Math.cos(i * 3 + t) * 30, '#ffb924', 2, 2)
        }
      } else if (!night) {
        const count = season === 'summer' ? 3 : season === 'spring' ? 2 : 1
        for (let i = 0; i < count; i++) {
          const x = w * (0.5 + 0.34 * Math.cos(t * 0.24 + i * 2))
          const y = h * (0.38 + 0.22 * Math.sin(t * 0.7 + i))
          if (weather === 'sunny') stamp(x, y, Math.sin(t * 8) > 0 ? ['** **', ' *#* ', '** **'] : [' *#* ', '  #  '], petal)
          if (i === 0 || (season === 'summer' && i === 1)) {
            stamp(w - x, h - y, ['   #   ', '***#***', ' **#** ', '   #   ', '   #   '], leaf)
            if (t % 6 < 1) ring(w - x, h - y, (t % 6) * 16, 1 - t % 6)
          }
        }
      }
    }
    if (weather === 'cloudy') {
      ctx.globalAlpha = 0.07
      for (let i = 0; i < 3; i++) {
        const x = ((w + 240) * ((t * 0.021 + i * 0.41) % 1)) - 120
        for (let j = -4; j <= 4; j++) pixel(x + Math.abs(j) * cell * 4, h * (0.2 + i * 0.25) + j * cell * 3, ink, 60 - Math.abs(j) * 8, 3)
      }
    }
    if (weather === 'rain' || weather === 'snow') {
      const rain = weather === 'rain'
      const amount = rain ? settings.rainAmount : settings.snowAmount
      for (let i = 0; i < 110 * amount; i++) {
        const age = (t * (rain ? 1.7 : 0.24) + i * 0.317) % 1
        const x = w * ((i * 0.631) % 1) + (rain ? 0 : 13 * Math.sin(i + t))
        const y = h * ((i * 0.219) % 1)
        ctx.globalAlpha = 0.55
        if (age < 0.7) pixel(x, y - (0.7 - age) * 110, ink, rain ? 1 : 2, rain ? 4 : 2)
        else ring(x, y, (age - 0.7) * 35, 1 - age)
      }
    }
    ctx.globalAlpha = 1
  }
  return { scene, paint }
}
