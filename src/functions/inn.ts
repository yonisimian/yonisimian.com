// @unocss-include: UnoCSS skips plain .ts files, and PAINT_TOOLS holds icon classes.

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
})

/** Full date and time in the viewer's timezone, e.g. `12 Dec 2026, 14:03`. */
export const formatInnTime = (ms: number): string => timeFormat.format(ms)

export type PaintTool = 'pencil' | 'eraser' | 'picker' | 'hand'

/** Number keys pick tools by position: 1 is the first. */
export const PAINT_TOOLS: { id: PaintTool; label: string; icon: string }[] = [
  { id: 'pencil', label: 'Pencil', icon: 'i-ph-pencil-simple' },
  { id: 'eraser', label: 'Eraser', icon: 'i-ph-eraser' },
  { id: 'picker', label: 'Pick colour', icon: 'i-ph-eyedropper' },
  { id: 'hand', label: 'Move around', icon: 'i-ph-hand' }
]

/** CSS px per wall pixel. The smallest keeps every wall pixel a visible block, even on phones. */
export const ZOOM_STEPS = [4, 6, 8, 12, 16, 24, 32] as const

export function stepZoom(zoom: number, by: number): number {
  const index = ZOOM_STEPS.findIndex((step) => step >= zoom)
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, index + by))]
}

/** The zoom step closest to `target`, by ratio. */
export const nearestZoom = (target: number): number =>
  ZOOM_STEPS.reduce((best, step) =>
    Math.abs(Math.log(step / target)) < Math.abs(Math.log(best / target)) ? step : best
  )
