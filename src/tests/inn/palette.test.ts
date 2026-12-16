import { describe, expect, it } from 'vitest'
import { PALETTE_SIZE, PAPER } from '/@/inn/core/paint'
import { ENDESGA_32, oklab, PALETTE_VIEWS, SWATCH_ORDER, viewTable } from '/@/inn/core/palette'

const HEX = /^[0-9a-f]{6}$/

describe('palette', () => {
  it('stores 32 distinct Endesga colours with white as the paper', () => {
    expect(ENDESGA_32).toHaveLength(PALETTE_SIZE)
    expect(new Set(ENDESGA_32).size).toBe(PALETTE_SIZE)
    expect(ENDESGA_32[PAPER]).toBe('ffffff')
  })

  it('shows every slot once', () => {
    expect([...SWATCH_ORDER].sort((a, b) => a - b)).toEqual([...ENDESGA_32.keys()])
  })

  it('ships views of at most 32 distinct colours', () => {
    expect(PALETTE_VIEWS.map((view) => view.colours.length)).toEqual([32, 28, 16, 16, 32])
    for (const { colours } of PALETTE_VIEWS) {
      expect(colours.every((hex) => HEX.test(hex))).toBe(true)
      expect(new Set(colours).size).toBe(colours.length)
    }
  })

  it('shows Endesga 32 as stored', () => {
    expect(viewTable(PALETTE_VIEWS[0])).toEqual(ENDESGA_32)
  })

  it('maps every slot to a colour of the view', () => {
    for (const view of PALETTE_VIEWS) {
      const table = viewTable(view)
      expect(table).toHaveLength(PALETTE_SIZE)
      expect(table.every((hex) => view.colours.includes(hex))).toBe(true)
    }
  })

  it('keeps colours recognisable in every view', () => {
    const red = ENDESGA_32.indexOf('e43b44')
    const blue = ENDESGA_32.indexOf('124e89')
    for (const view of PALETTE_VIEWS) {
      const table = viewTable(view)
      expect(oklab(table[PAPER])[0]).toBeGreaterThan(0.95)
      // OKLab's a axis runs green to red, b blue to yellow.
      expect(oklab(table[red])[1]).toBeGreaterThan(0.1)
      expect(oklab(table[blue])[2]).toBeLessThan(-0.05)
    }
  })
})
