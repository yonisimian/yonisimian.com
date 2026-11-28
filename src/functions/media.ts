const MEDIA_BASE_URL = (import.meta.env.VITE_MEDIA_BASE_URL || '/media').replace(/\/+$/, '')

export const mediaUrl = (...segments: string[]): string =>
  `${MEDIA_BASE_URL}/${encodeURI(segments.join('/'))}`

const FAMILY_MEDIA_BASE_URL = (
  import.meta.env.VITE_FAMILY_MEDIA_BASE_URL || '/media'
).replace(/\/+$/, '')

export const familyMediaUrl = (...segments: string[]): string =>
  `${FAMILY_MEDIA_BASE_URL}/${encodeURI(segments.join('/'))}`
