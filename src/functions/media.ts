const MEDIA_BASE_URL = (import.meta.env.VITE_MEDIA_BASE_URL || '/media').replace(/\/+$/, '')

export const mediaUrl = (...segments: string[]): string =>
  `${MEDIA_BASE_URL}/${encodeURI(segments.join('/'))}`

// Read lazily so tests can stub it; the build fails early when it is unset
export const familyMediaUrl = (...segments: string[]): string => {
  const base = import.meta.env.VITE_FAMILY_MEDIA_BASE_URL?.replace(/\/+$/, '')
  if (!base) throw new Error('VITE_FAMILY_MEDIA_BASE_URL is not set')
  return `${base}/${encodeURI(segments.join('/'))}`
}
