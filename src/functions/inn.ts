const timeFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
})

/** Full date and time in the viewer's timezone, e.g. `12 Dec 2026, 14:03`. */
export const formatInnTime = (ms: number): string => timeFormat.format(ms)
