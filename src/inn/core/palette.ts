/**
 * The stored palette: a wall pixel holding slot `i` is `ENDESGA_32[i]`.
 * The order is part of the data format, so it never changes, or the whole wall would recolour.
 * Lospec's order, with white moved first to be the paper.
 */
export const ENDESGA_32: readonly string[] = [
  'ffffff',
  'be4a2f',
  'd77643',
  'ead4aa',
  'e4a672',
  'b86f50',
  '733e39',
  '3e2731',
  'a22633',
  'e43b44',
  'f77622',
  'feae34',
  'fee761',
  '63c74d',
  '3e8948',
  '265c42',
  '193c3e',
  '124e89',
  '0099db',
  '2ce8f5',
  'c0cbdc',
  '8b9bb4',
  '5a6988',
  '3a4466',
  '262b44',
  '181425',
  'ff0044',
  '68386c',
  'b55088',
  'f6757a',
  'e8b796',
  'c28569'
]

/** Slots in the order the palette shows them: greys and cools first, then warms, ramps kept together. */
// prettier-ignore
export const SWATCH_ORDER: readonly number[] = [
  0, 20, 21, 22, 23, 24, 25, 17, 18, 19, 13, 14, 15, 16, 27, 28,
  12, 11, 10, 1, 9, 26, 8, 29, 3, 30, 4, 31, 2, 5, 6, 7
]

export interface PaletteView {
  id: string
  name: string
  /** At most 32 colours; each slot is shown as its nearest one. */
  colours: readonly string[]
}

export const PALETTE_VIEWS: readonly PaletteView[] = [
  { id: 'endesga-32', name: 'Endesga 32', colours: ENDESGA_32 },
  {
    id: 'ms-paint',
    name: 'MS Paint',
    // Win95 to XP's default colour box
    colours: [
      '000000',
      '808080',
      '800000',
      '808000',
      '008000',
      '008080',
      '000080',
      '800080',
      '808040',
      '004040',
      '0080ff',
      '004080',
      '8000ff',
      '804000',
      'ffffff',
      'c0c0c0',
      'ff0000',
      'ffff00',
      '00ff00',
      '00ffff',
      '0000ff',
      'ff00ff',
      'ffff80',
      '00ff80',
      '80ffff',
      '8080ff',
      'ff0080',
      'ff8040'
    ]
  },
  {
    id: 'pico-8',
    name: 'PICO-8',
    colours: [
      '000000',
      '1d2b53',
      '7e2553',
      '008751',
      'ab5236',
      '5f574f',
      'c2c3c7',
      'fff1e8',
      'ff004d',
      'ffa300',
      'ffec27',
      '00e436',
      '29adff',
      '83769c',
      'ff77a8',
      'ffccaa'
    ]
  },
  {
    id: 'sweetie-16',
    name: 'Sweetie 16',
    colours: [
      '1a1c2c',
      '5d275d',
      'b13e53',
      'ef7d57',
      'ffcd75',
      'a7f070',
      '38b764',
      '257179',
      '29366f',
      '3b5dc9',
      '41a6f6',
      '73eff7',
      'f4f4f4',
      '94b0c2',
      '566c86',
      '333c57'
    ]
  },
  {
    id: 'r-place-2022',
    name: 'r/place 2022',
    colours: [
      '6d001a',
      'be0039',
      'ff4500',
      'ffa800',
      'ffd635',
      'fff8b8',
      '00a368',
      '00cc78',
      '7eed56',
      '00756f',
      '009eaa',
      '00ccc0',
      '2450a4',
      '3690ea',
      '51e9f4',
      '493ac1',
      '6a5cff',
      '94b3ff',
      '811e9f',
      'b44ac0',
      'e4abff',
      'de107f',
      'ff3881',
      'ff99aa',
      '6d482f',
      '9c6926',
      'ffb470',
      '000000',
      '515252',
      '898d90',
      'd4d7d9',
      'ffffff'
    ]
  }
]

type Lab = [number, number, number]

const linear = (channel: number): number => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** sRGB hex to OKLab, where distances match perceived colour differences. */
export function oklab(hex: string): Lab {
  const n = parseInt(hex, 16)
  const r = linear(n >> 16)
  const g = linear((n >> 8) & 255)
  const b = linear(n & 255)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

const distance = (a: Lab, b: Lab): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/**
 * The view's colour for every stored slot: the nearest one in OKLab, so a red stroke stays reddish.
 * Repeating a 16-colour palette twice instead would scramble drawings.
 */
export function viewTable(view: PaletteView): string[] {
  const labs = view.colours.map(oklab)
  return ENDESGA_32.map((hex) => {
    const lab = oklab(hex)
    let best = 0
    for (let i = 1; i < labs.length; i++) {
      if (distance(lab, labs[i]) < distance(lab, labs[best])) best = i
    }
    return view.colours[best]
  })
}
