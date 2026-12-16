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

/** A rectangle of wall pixels, edges inclusive. */
export interface Bounds {
  x0: number
  y0: number
  x1: number
  y1: number
}

export function strokeBounds({ p }: Stroke): Bounds {
  const bounds = { x0: p[0], y0: p[1], x1: p[0], y1: p[1] }
  for (let i = 2; i < p.length; i += 2) {
    bounds.x0 = Math.min(bounds.x0, p[i])
    bounds.x1 = Math.max(bounds.x1, p[i])
    bounds.y0 = Math.min(bounds.y0, p[i + 1])
    bounds.y1 = Math.max(bounds.y1, p[i + 1])
  }
  return bounds
}

/**
 * A client's wall, showing its own strokes before the server answers them.
 * `displayed` is always `confirmed` plus the unanswered strokes, in order. Painting only sets
 * pixels, so re-applying them after someone else's stroke reproduces the server's order.
 */
export class PaintReplica {
  /** The server's strokes only. */
  readonly confirmed = new Uint8Array(WALL_SIZE * WALL_SIZE)
  readonly displayed = new Uint8Array(WALL_SIZE * WALL_SIZE)
  /** The visitor's strokes the server hasn't answered yet, oldest first. */
  private readonly pending: Stroke[] = []

  /** The server may or may not have applied the unanswered strokes, so they are dropped. */
  reset(wall: Uint8Array): void {
    this.confirmed.set(wall)
    this.displayed.set(wall)
    this.pending.length = 0
  }

  /** The visitor's stroke, drawn before it is sent. Until then it may grow through `extend`. */
  draw(stroke: Stroke): void {
    this.pending.push(stroke)
    paintStroke(stroke, this.displayed)
  }

  extend(stroke: Stroke, x: number, y: number): void {
    stroke.p.push(x, y)
    paintStroke({ c: stroke.c, p: stroke.p.slice(-4) }, this.displayed)
  }

  /** Someone else's stroke, in the server's order. */
  remote(stroke: Stroke): void {
    paintStroke(stroke, this.confirmed)
    paintStroke(stroke, this.displayed)
    for (const own of this.pending) paintStroke(own, this.displayed)
  }

  /** The server accepted the oldest unanswered stroke. */
  confirm(): void {
    const stroke = this.pending.shift()
    if (stroke) paintStroke(stroke, this.confirmed)
  }

  /** The server refused the oldest unanswered stroke. Returns it, as only its pixels changed. */
  reject(): Stroke | undefined {
    const stroke = this.pending.shift()
    if (!stroke) return undefined
    this.displayed.set(this.confirmed)
    for (const own of this.pending) paintStroke(own, this.displayed)
    return stroke
  }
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
