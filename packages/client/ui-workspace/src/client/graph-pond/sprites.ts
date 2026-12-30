/** Draw in integer cells so a turn never blurs the edge of a fin. */
import type { PondFish } from './school.ts'

const coats = [
  ['#f2e7cb', '#c6442a'], ['#fbecd2', '#d55232'], ['#eaae47', '#ffdb78'], ['#d3dadd', '#25364a'],
  ['#fff0df', '#c73e2e'], ['#354657', '#738484'], ['#dc4931', '#fd7e46'], ['#ffb03f', '#ca4b21'],
  ['#ffcba0', '#ed6935'], ['#ff9047', '#d44a27'], ['#e6f4f3', '#849ba2'], ['#6eadd3', '#245683'],
  ['#f89862', '#a3323b'], ['#ad3736', '#e87139'], ['#ffe19d', '#be8023'], ['#c5d2d9', '#697891'],
] as const

/** Paint one top-down fish as crisp colored blocks.
 * @param ctx - Pixel-grid drawing surface.
 * @param fish - Saved pattern, size and optional brush strokes.
 * @param x - Body center in grid cells.
 * @param y - Vertical center in grid cells.
 * @param angle - Heading in radians.
 * @param phase - Tail beat in radians.
 * @param scale - Cell size for each mark.
 */
export function drawKoi(ctx: CanvasRenderingContext2D, fish: PondFish, x: number, y: number,
  angle: number, phase: number, scale: number): void {
  const [base, accent] = coats[fish.palette] ?? coats[0]
  const cos = Math.cos(angle) * scale
  const sin = Math.sin(angle) * scale
  const cell = Math.ceil(scale * 1.12)
  const ink = '#32495a'
  function dot(u: number, v: number, color: string) {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x + u * cos - v * sin), Math.round(y + u * sin + v * cos), cell, cell)
  }
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const sway = Math.sin(phase - 1) * (2 + i * 0.6)
      dot(-7 - i, sway + sign * i * 0.65, ink)
      dot(-7 - i, sway + sign * (i * 0.65 + 0.75), accent)
      dot(2 - i, sign * (2 + i * 0.65 + Math.sin(phase) * 0.45), ink)
      dot(3 - i, sign * (2 + i * 0.55), base)
    }
  }
  const spans = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 2, 2, 1]
  for (const [i, radius] of spans.entries()) {
    const u = i - 8
    const sway = u < 0 ? Math.sin(phase + u / 8) * u ** 2 / 32 : 0
    for (let v = -radius; v <= radius; v++) {
      const mask = Math.sin(u * 1.15 + fish.seed + v * 0.45)
      let color: string = (fish.palette === 4 ? u > 3 && Math.abs(v) < 2 : mask > 0.15) ? accent : base
      if (fish.palette === 1 && mask < -0.65) color = ink
      for (const mark of fish.marks) {
        if ((u * 4 - mark.x) ** 2 + (v * 4 - mark.y) ** 2 <= mark.r ** 2 + 5) color = mark.color
      }
      if (Math.abs(v) === radius && radius > 0) color = ink
      if (u === 5 && Math.abs(v) === 1) color = '#162033'
      if (v === -1 && (u === 2 || u === 3)) color = '#fffae7'
      dot(u, v + sway, color)
    }
  }
}
