import { describe, expect, it } from 'vitest'
import {
  decodeWall,
  encodeWall,
  FLUSH_IDLE_MS,
  FRAMES,
  INK,
  isValidStroke,
  MAX_STROKE_POINTS,
  nextFlushAt,
  paintStroke,
  PALETTE_SIZE,
  STROKE_BATCH_MS,
  strokeInk,
  WALL_SIZE,
  type Stroke
} from '/@/inn/core/paint'
import { DAY_MS } from '/@/inn/core/rateLimit'

const W = WALL_SIZE

const paint = (...strokes: Stroke[]) => {
  const wall = new Uint8Array(W * W)
  for (const stroke of strokes) paintStroke(stroke, wall)
  return wall
}

const pixel = (wall: Uint8Array, x: number, y: number) => wall[y * W + x]

const painted = (wall: Uint8Array) => wall.filter((c) => c !== 0).length

describe('isValidStroke', () => {
  const valid = (stroke: Partial<Stroke>) => isValidStroke({ c: 1, p: [10, 10], ...stroke })

  it('checks the colour slot', () => {
    expect(valid({ c: 0 })).toBe(true)
    expect(valid({ c: PALETTE_SIZE - 1 })).toBe(true)
    expect(valid({ c: PALETTE_SIZE })).toBe(false)
    expect(valid({ c: -1 })).toBe(false)
    expect(valid({ c: 1.5 })).toBe(false)
  })

  it('takes 1 to 64 whole points inside the wall', () => {
    const points = (n: number) => Array.from({ length: n }, (_, i) => [i, i]).flat()
    expect(valid({ p: [] })).toBe(false)
    expect(valid({ p: [10] })).toBe(false)
    expect(valid({ p: [10, 10, 11] })).toBe(false)
    expect(valid({ p: points(MAX_STROKE_POINTS - 1) })).toBe(true)
    expect(valid({ p: points(MAX_STROKE_POINTS) })).toBe(true)
    expect(valid({ p: points(MAX_STROKE_POINTS + 1) })).toBe(false)
    expect(valid({ p: [0, W - 1] })).toBe(true)
    expect(valid({ p: [0, W] })).toBe(false)
    expect(valid({ p: [-1, 0] })).toBe(false)
    expect(valid({ p: [0.5, 0] })).toBe(false)
  })

  it('caps a stroke at the ink capacity', () => {
    const full = [0, 0, 500, 0, 0, 0, 500, 0, 1, 0]
    const over = [0, 0, 500, 0, 0, 0, 500, 0, 0, 0]
    expect(strokeInk({ c: 1, p: full })).toBe(INK.capacity)
    expect(valid({ p: full })).toBe(true)
    expect(strokeInk({ c: 1, p: over })).toBe(INK.capacity + 1)
    expect(valid({ p: over })).toBe(false)
  })
})

describe('strokeInk', () => {
  it('charges one unit per pixel drawn', () => {
    expect(strokeInk({ c: 1, p: [10, 10] })).toBe(1)
    expect(strokeInk({ c: 1, p: [0, 0, 10, 3] })).toBe(11)
    expect(strokeInk({ c: 1, p: [0, 0, 10, 3, 10, 3, 0, 0] })).toBe(21)
  })
})

describe('paintStroke', () => {
  it('paints a dot as one pixel', () => {
    const wall = paint({ c: 5, p: [300, 20] })
    expect(painted(wall)).toBe(1)
    expect(pixel(wall, 300, 20)).toBe(5)
  })

  it('draws gapless lines with one pixel per ink unit', () => {
    for (const p of [
      [0, 0, 7, 7],
      [7, 0, 0, 7],
      [0, 0, 10, 3],
      [20, 20, 17, 5]
    ]) {
      const stroke = { c: 1, p }
      const wall = paint(stroke)
      expect(painted(wall)).toBe(strokeInk(stroke))
      expect(pixel(wall, p[0], p[1])).toBe(1)
      expect(pixel(wall, p[2], p[3])).toBe(1)
    }
  })

  it('reaches both wall corners', () => {
    const wall = paint({ c: 3, p: [0, 0, W - 1, W - 1] })
    expect(pixel(wall, 0, 0)).toBe(3)
    expect(pixel(wall, W - 1, W - 1)).toBe(3)
    expect(painted(wall)).toBe(W)
  })

  it('converges when every client re-applies the server order', () => {
    const a: Stroke = { c: 3, p: [100, 100, 140, 120, 160, 100] }
    const b: Stroke = { c: 9, p: [120, 80, 120, 140] }
    const server = paint(b, a)
    expect(paint(a, b, a)).toEqual(server)
    expect(paint(b, b, a)).toEqual(server)
    expect(paint(a, b)).not.toEqual(server)
  })
})

describe('wall codec', () => {
  it('round-trips blank, drawn, solid, and worst-case walls', () => {
    const blank = new Uint8Array(W * W)
    const drawn = paint({ c: 7, p: [3, 3, 200, 60, 10, 127] })
    const solid = new Uint8Array(W * W).fill(PALETTE_SIZE - 1)
    const checker = new Uint8Array(W * W).map((_, i) => i % 2)
    for (const wall of [blank, drawn, solid, checker]) {
      expect(decodeWall(encodeWall(wall))).toEqual(wall)
    }
    expect(encodeWall(blank)).toHaveLength((2 * W * W) / 256)
    expect(encodeWall(checker)).toHaveLength(2 * W * W)
  })

  it('rejects malformed data', () => {
    const valid = encodeWall(new Uint8Array(W * W).fill(1))
    expect(decodeWall(new Uint8Array())).toBeNull()
    expect(decodeWall(valid.subarray(1))).toBeNull()
    expect(decodeWall(valid.subarray(2))).toBeNull()
    expect(decodeWall(Uint8Array.of(...valid, 1, 0))).toBeNull()
    expect(decodeWall(valid.map((b, i) => (i === 0 ? PALETTE_SIZE : b)))).toBeNull()
  })
})

describe('paint scheduling', () => {
  it('budgets enough frames for two people drawing on one IP', () => {
    expect(1000 / FRAMES.refillMs).toBeGreaterThanOrEqual(2 * (1000 / STROKE_BATCH_MS))
  })

  it('flushes after a pause, or at the latest every 10 s', () => {
    expect(nextFlushAt(0, 0)).toBe(2_000)
    expect(nextFlushAt(0, 7_999)).toBe(9_999)
    expect(nextFlushAt(0, 8_000)).toBe(10_000)
    expect(nextFlushAt(0, 9_000)).toBe(10_000)
  })

  it('writes the wall within the 50,000 rows a day budgeted for paint', () => {
    expect(DAY_MS / FLUSH_IDLE_MS).toBeLessThanOrEqual(50_000)
  })
})
