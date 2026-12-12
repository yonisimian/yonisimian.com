import type { BucketConfig } from './rateLimit'

export const WALL_SIZE = 512
export const PALETTE_SIZE = 32
/** Palette slot of the blank wall, so a zero-filled wall is blank. */
export const PAPER = 0
export const MAX_STROKE_POINTS = 64
/** One token per pixel drawn. */
export const INK: BucketConfig = { capacity: 2_000, refillMs: 5 }
export const STROKE_BATCH_MS = 100
/** Incoming frames per IP, valid or not. Going over closes the socket. */
export const FRAMES: BucketConfig = { capacity: 40, refillMs: 40 }
export const FLUSH_IDLE_MS = 2_000
export const FLUSH_MAX_MS = 10_000

/** A 1px pencil line: colour slot `c` and points `p` as flat `[x0, y0, x1, y1, …]`. */
export interface Stroke {
  c: number
  p: number[]
}

/** Also caps the ink at the bucket's capacity: a costlier stroke could never pass. */
export function isValidStroke(stroke: Stroke): boolean {
  const { c, p } = stroke
  if (!Number.isInteger(c) || c < 0 || c >= PALETTE_SIZE) return false
  if (p.length < 2 || p.length > 2 * MAX_STROKE_POINTS || p.length % 2 !== 0) return false
  if (!p.every((v) => Number.isInteger(v) && v >= 0 && v < WALL_SIZE)) return false
  return strokeInk(stroke) <= INK.capacity
}

/** Ink cost: the number of pixels the stroke draws, joints counted once. */
export function strokeInk({ p }: Stroke): number {
  let pixels = 1
  for (let i = 2; i < p.length; i += 2) {
    pixels += Math.max(Math.abs(p[i] - p[i - 2]), Math.abs(p[i + 1] - p[i - 1]))
  }
  return pixels
}

/** Calls `visit` for every Bresenham point along the polyline, joints included. */
function walk(p: readonly number[], visit: (x: number, y: number) => void): void {
  let [x, y] = p
  visit(x, y)
  for (let i = 2; i < p.length; i += 2) {
    const tx = p[i]
    const ty = p[i + 1]
    const dx = Math.abs(tx - x)
    const dy = -Math.abs(ty - y)
    const sx = x < tx ? 1 : -1
    const sy = y < ty ? 1 : -1
    let err = dx + dy
    while (x !== tx || y !== ty) {
      const e2 = 2 * err
      if (e2 >= dy) {
        err += dy
        x += sx
      }
      if (e2 <= dx) {
        err += dx
        y += sy
      }
      visit(x, y)
    }
  }
}

/** Rasterises a valid stroke into the row-major wall of palette slots, without anti-aliasing. */
export function paintStroke(stroke: Stroke, wall: Uint8Array): void {
  walk(stroke.p, (x, y) => (wall[y * WALL_SIZE + x] = stroke.c))
}

/**
 * Run-length encodes the wall as `[slot, run - 1]` byte pairs.
 * Synchronous, so a connect frame is built in the same event as the strokes around it.
 */
export function encodeWall(wall: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 * wall.length)
  let n = 0
  for (let i = 0; i < wall.length;) {
    const slot = wall[i]
    let run = 1
    while (run < 256 && i + run < wall.length && wall[i + run] === slot) run++
    out[n++] = slot
    out[n++] = run - 1
    i += run
  }
  return out.slice(0, n)
}

/** Decodes `encodeWall` output; `null` if it is malformed. */
export function decodeWall(data: Uint8Array): Uint8Array | null {
  const wall = new Uint8Array(WALL_SIZE * WALL_SIZE)
  if (data.length % 2 !== 0) return null
  let n = 0
  for (let i = 0; i < data.length; i += 2) {
    const run = data[i + 1] + 1
    if (data[i] >= PALETTE_SIZE || n + run > wall.length) return null
    wall.fill(data[i], n, n + run)
    n += run
  }
  return n === wall.length ? wall : null
}

/**
 * When the dirty wall must be flushed: soon after drawing stops, and regularly while it continues.
 * Flushes stay at least `FLUSH_IDLE_MS` apart, which bounds the rows written per day.
 */
export const nextFlushAt = (firstDirtyAt: number, lastStrokeAt: number): number =>
  Math.min(lastStrokeAt + FLUSH_IDLE_MS, firstDirtyAt + FLUSH_MAX_MS)
