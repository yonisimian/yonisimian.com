import { familyMediaUrl } from '/@/functions/media'
import type {
  FamilyMediaAlbum,
  FamilyMediaAlbumIndex,
  FamilyMediaAlbumManifest
} from '/@/types/familyMedia'
import type { MediaItem } from '/@/types/media'

export const isAlbumId = (value: string): boolean => /^[a-z0-9][a-z0-9-]*$/.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isRelativeAssetPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !/[?#]/.test(value) &&
  !value.split('/').some((part) => part === '' || part === '.' || part === '..')

const isVariant = (value: unknown): value is { url: string; bytes: number } =>
  isRecord(value) &&
  isRelativeAssetPath(value.url) &&
  typeof value.bytes === 'number' &&
  Number.isInteger(value.bytes) &&
  value.bytes >= 0

const isItem = (value: unknown): value is FamilyMediaAlbumManifest['items'][number] => {
  if (!isRecord(value) || !isRecord(value.variants)) return false
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.type === 'photo' || value.type === 'video') &&
    typeof value.width === 'number' &&
    Number.isFinite(value.width) &&
    value.width > 0 &&
    typeof value.height === 'number' &&
    Number.isFinite(value.height) &&
    value.height > 0 &&
    (value.takenAt === undefined || typeof value.takenAt === 'string') &&
    (value.place === undefined || typeof value.place === 'string') &&
    (value.caption === undefined || typeof value.caption === 'string') &&
    isVariant(value.variants.thumb) &&
    isVariant(value.variants.display) &&
    (value.variants.original === undefined || isVariant(value.variants.original))
  )
}

const isAlbumSummary = (value: unknown): value is FamilyMediaAlbumIndex['albums'][number] =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  isAlbumId(value.id) &&
  typeof value.title === 'string' &&
  value.title.trim().length > 0 &&
  isRelativeAssetPath(value.cover) &&
  typeof value.count === 'number' &&
  Number.isInteger(value.count) &&
  value.count >= 0 &&
  (value.date === undefined || value.date === null || typeof value.date === 'string')

export const parseFamilyMediaManifest = (
  value: unknown,
  expectedAlbumId: string
): FamilyMediaAlbumManifest => {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isAlbumId(expectedAlbumId) ||
    value.id !== expectedAlbumId ||
    typeof value.title !== 'string' ||
    value.title.trim().length === 0 ||
    typeof value.generatedAt !== 'string' ||
    !isRelativeAssetPath(value.cover) ||
    !Array.isArray(value.items) ||
    !value.items.every(isItem) ||
    value.items.length !== value.count ||
    typeof value.count !== 'number' ||
    !Number.isInteger(value.count) ||
    value.count < 1 ||
    (value.date !== undefined && typeof value.date !== 'string') ||
    (value.place !== undefined && typeof value.place !== 'string') ||
    (value.archive !== undefined && !isVariant(value.archive))
  ) {
    throw new Error('The album manifest is invalid or has an unsupported version.')
  }
  return value as unknown as FamilyMediaAlbumManifest
}

export const parseFamilyMediaAlbumIndex = (value: unknown): FamilyMediaAlbumIndex => {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.generatedAt !== 'string' ||
    !Array.isArray(value.albums) ||
    !value.albums.every(isAlbumSummary)
  ) {
    throw new Error('The album index is invalid or has an unsupported version.')
  }
  return value as unknown as FamilyMediaAlbumIndex
}

export const toMediaItems = (album: FamilyMediaAlbumManifest): MediaItem[] =>
  album.items.map((item) => {
    const thumb = familyMediaUrl(album.id, item.variants.thumb.url)
    const src = familyMediaUrl(album.id, item.variants.display.url)
    return item.type === 'photo'
      ? {
          type: 'photo',
          src,
          thumb,
          width: item.width,
          height: item.height,
          alt: item.caption || album.title
        }
      : {
          type: 'video',
          src,
          poster: thumb,
          thumb,
          width: item.width,
          height: item.height,
          alt: item.caption || album.title
        }
  })

export const albumCoverUrl = (album: Pick<FamilyMediaAlbum, 'id' | 'cover'>): string =>
  familyMediaUrl(album.id, album.cover)

export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

export const formatAlbumDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  })

export const formatBytes = (bytes: number): string => {
  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1000)), 3)
  return `${(bytes / 1000 ** exponent).toFixed(exponent > 1 ? 1 : 0)} ${units[exponent]}`
}
