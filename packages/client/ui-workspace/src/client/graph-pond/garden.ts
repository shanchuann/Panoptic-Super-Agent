/** Pixel scenery beneath the moving school. Sizes are in canvas cells, not layout pixels. */
import type { PondAppearance } from './preference.ts'

type Season = PondAppearance['season']
const seasons = {
  spring: ['#355a61', '#508373', '#94b879', '#d1da91', '#bb597c', '#f594a6', '#ffdfce'],
  summer: ['#154354', '#28685d', '#60a060', '#c1d662', '#659839', '#9cc944', '#fff3a5'],
  autumn: ['#303e48', '#47645a', '#909558', '#ded076', '#a13929', '#e7692a', '#ffb343'],
  winter: ['#294459', '#567287', '#879bad', '#d3e6ec', '#586a88', '#a4bccf', '#f3f9f9'],
} as const

/**
 * Bake submerged cobbles, reeds, mossy rocks and two overhanging boughs on resize or season change.
 * @param width - Scene width in canvas pixels.
 * @param height - Scene height in canvas pixels.
 * @param season - Palette and plant habit.
 * @param night - Moonlit highlights in place of sunlit stones.
 * @returns A transparent, reusable layer with open water around the graph.
 */
export function garden(width: number, height: number, season: Season, night: boolean): HTMLCanvasElement {
  const result = document.createElement('canvas')
  result.width = width
  result.height = height
  const ctx = result.getContext('2d')
  if (!ctx) throw new Error('Pond scenery is unavailable')
  const scale = Math.max(0.46, Math.min(2.4, Math.min(width, height) / 285))
  const [dark, moss, green, tip, deep, mid, light] = seasons[season]
  let seed = 93219
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const dot = (x: number, y: number, color: string, opacity: number, w = 1, h = 1) => {
    ctx.fillStyle = color
    ctx.globalAlpha = opacity
    ctx.fillRect(Math.round(x * scale), Math.round(y * scale), Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)))
  }
  const W = width / scale
  const H = height / scale
  const frost = season === 'winter'
  const stone = (x: number, y: number, r: number, submerged: boolean) => {
    const slope = rand() * 0.5 - 0.25
    const sy = 0.58 + rand() * 0.29
    const a = submerged ? 0.19 : 0.85
    const face = night ? '#93bfcf' : '#849b96'
    const shine = night ? '#ceebf3' : '#d4dbbc'
    for (let j = -r; j <= r; j++) {
      const n = j / r
      const dx = Math.round(Math.sqrt(1 - n * n) * r + rand() * 0.8)
      const left = x - dx + j * slope
      const row = y + j * sy
      dot(left + 2, row + 2, dark, a * 0.32, dx * 2 + 1)
      dot(left, row, dark, a * 0.74, dx * 2 + 1)
      if (n < 0.52) dot(left, row, face, a, Math.max(1, dx * (1.74 - n * 0.28)))
      if (n < -0.06) dot(left + 1, row, shine, a * 0.7, 1 + dx * (1.1 - n * 0.32))
      if (submerged) continue
      if (n < -0.44 + rand() * 0.26) dot(left, row, frost ? light : green, 0.88, dx * (1.35 + rand() * 0.4))
      for (let i = 0; i < dx / 3; i++) {
        dot(left + rand() * dx * 1.9, row, n < -0.35 ? (rand() > 0.5 ? tip : moss) : dark, 0.12 + rand() * 0.36, rand() * 3)
      }
    }
    dot(x - r, y + r * sy + 2, '#d8f5ea', 0.9, r * 1.5)
    dot(x - r * 1.3, y + r * sy + 4, moss, a * 0.58, r * 0.7)
  }
  const reeds = (x: number, y: number, height: number) => {
    for (let i = 0; i < 17; i++) {
      const dx = (rand() - 0.5) * 1.9
      const dy = Math.sin(i * 2.4) * 0.4 - 0.5
      const length = height * (0.45 + rand() * 0.55)
      for (let j = 0; j < length; j++) {
        const f = j / length
        const X = x + dx * j
        const Y = y + j * dy - Math.sin(f * Math.PI) * length * 0.28
        dot(X, Y + 1, dark, 0.64, f < 0.6 ? 2 : 1)
        dot(X, Y, i % 3 ? green : tip, 0.84)
      }
    }
  }
  const flower = (x: number, y: number) => {
    for (const [i, j] of [[0, -2], [2, -1], [1, 1], [-1, 1], [-2, -1]] as const) {
      dot(x + i, y + j + 1, deep, 0.55, 2, 2)
      dot(x + i, y + j, season === 'spring' ? light : '#fff3d2', 0.98, 2, 2)
    }
    dot(x, y, '#e09733', 1, 2, 2)
  }
  const island = (x: number, y: number, r: number) => {
    for (let i = 0; i < 34; i++) {
      const dist = r * (0.7 + rand() * 2.3)
      stone(x + Math.cos(i * 2.4) * dist, y + Math.sin(i * 2.4) * dist * 0.86, 1 + Math.floor(rand() * r * 0.44), true)
    }
    reeds(x + r * 0.6, y, r * 1.7)
    stone(x, y, r, false)
    stone(x - r, y + r * 0.5, Math.ceil(r * 0.53), false)
    reeds(x - r * 0.58, y + r * 0.86, r * 1.2)
    for (let i = 0; i < 14; i++) {
      const u = x + Math.sin(i * 2.4) * (r + rand() * 7)
      const v = y + Math.cos(i * 2.4) * r * 0.85
      if (!frost && i % 3 === 0) flower(u, v)
      else dot(u, v, tip, 0.7, 2, 2)
    }
  }
  const bough = (x: number, y: number, dx: number, dy: number, depth: number) => {
    const n = Math.ceil(Math.hypot(dx, dy))
    for (let i = 0; i < n; i++) {
      const X = x + dx * i / n
      const Y = y + dy * i / n + Math.sin(i / n * Math.PI) * 2
      dot(X, Y, dark, 0.9, depth + 1, depth + 1)
      dot(X, Y, '#9b7954', 0.67, depth, 1)
    }
    if (depth > 0) {
      for (const angle of [-0.72, 0.05, 0.86]) {
        const a = angle + rand() * 0.35
        const k = 0.51 + rand() * 0.31
        bough(x + dx, y + dy, k * (dx * Math.cos(a) - dy * Math.sin(a)), k * (dx * Math.sin(a) + dy * Math.cos(a)), depth - 1)
      }
      return
    }
    for (let i = 0; i < (frost ? 5 : 20); i++) {
      const u = x + dx + (rand() - 0.5) * 22
      const v = y + dy + (rand() - 0.5) * 16
      const shade = rand() < 0.2 ? moss : deep
      dot(u - 2, v + 2, dark, 0.32, 6, 3)
      dot(u - 3, v, shade, 0.9, 7, 2)
      dot(u - 1, v - 2, mid, 0.96, 3, 5)
      dot(u - 2, v - 1, mid, 0.95, 5)
      dot(u - 2, v - 2, light, 0.9)
      dot(u, v - 3, light, 0.96, 1, 2)
      dot(u + 2, v - 2, light, 0.83)
      if (season === 'spring' && i % 6 === 0) flower(u, v)
    }
  }
  const portrait = W < H
  // The shallow bed breaks up near the middle so labels keep the page's own background.
  const shallows = ctx.createImageData(width, height)
  const pixels = shallows.data
  const tone: [number, number, number] = night ? [108, 180, 207] : frost ? [74, 130, 155] : [21, 116, 116]
  const band = Math.max(1, Math.ceil(Math.min(width, height) / 380))
  for (let y = 0; y < height; y += band) {
    const v = y / height
    const b = y / scale
    const drift = Math.sin(b * 0.129) + Math.cos(b * 0.24) * 0.5
    for (let x = 0; x < width; x += band) {
      const u = x / width
      const a = x / scale
      const bank = Math.max(Math.abs(u - 0.5) * 2, Math.abs(v - 0.43) * 1.68)
      const shelf = bank + Math.sin(a * 0.04 + drift) * 0.045 + Math.cos(b * 0.052 + a * 0.016) * 0.075
      const ripple = Math.sin(a * 0.14 + drift) + Math.cos(b * 0.21 + Math.sin(a * 0.123))
        + 0.48 * Math.sin((a + b) * 0.35)
      const gleam = Math.abs(ripple) < 0.052 + bank * 0.04
      const deepWater = shelf < 0.81 || Math.abs(u - 0.5) < 0.17
      if (!gleam && (deepWater || rand() > Math.min(0.25, (shelf - 0.81) * 0.89))) continue
      const opacity = gleam ? 75 + 74 * bank : (shelf - 0.65) * (66 + 44 * Math.abs(ripple))
      for (let j = y; j < Math.min(y + band, height); j++) {
        for (let i = x; i < Math.min(x + band, width); i++) {
          const offset = (j * width + i) * 4
          pixels[offset] = gleam ? 211 : tone[0]
          pixels[offset + 1] = gleam ? 254 : tone[1]
          pixels[offset + 2] = gleam ? 240 : tone[2]
          pixels[offset + 3] = opacity
        }
      }
    }
  }
  ctx.putImageData(shallows, 0, 0)
  // Keep individual cobbles irregular and follow the waterline, leaving gaps for the fish.
  for (let i = 0; i < (portrait ? 36 : W < 360 ? 46 : 74); i++) {
    const edge = i % 4
    const along = rand()
    const offset = 0.025 + rand() * 0.1 + 0.04 * Math.sin(along * 16)
    const u = edge === 0 ? offset : edge === 1 ? 1 - offset : along
    const v = edge === 2 ? offset : edge === 3 ? 0.8 - offset * 0.6 : along * 0.78
    if (Math.abs(u - 0.5) < 0.16) continue
    const r = Math.floor(3 + rand() * 6)
    stone(u * W, v * H, r, true)
    if (i % 5 === 0) reeds(u * W, v * H, r + 4)
  }
  if (W >= 360) {
    bough(W * 0.23, -4, -21, 11, 2)
    bough(0, 0.55 * H, 15, 8, 2)
    bough(W + 5, H * 0.4, -15, -11, 2)
    bough(W * 0.77, -4, -16, 13, 2)
  }
  island(0.065 * W, 0.17 * H, 17)
  island(0.94 * W, 0.59 * H, 14)
  island(0.13 * W, 0.79 * H, 12)
  if (!portrait) island(0.64 * W, 0.065 * H, 11)
  bough(W + 6, 0.04 * H, -Math.min(44, W * 0.105), 12, 3)
  bough(-4, 0.83 * H, Math.min(32, W * 0.085), -9, 3)
  bough(0.08 * W, -8, 16, 14, 2)
  if (!portrait) bough(W + 5, H * 0.88, -24, -16, 2)
  ctx.globalAlpha = 1
  return result
}
