interface FamilyMediaVariant {
  url: string
  bytes: number
}

interface FamilyMediaItem {
  id: string
  type: 'photo' | 'video'
  width: number
  height: number
  takenAt?: string
  place?: string
  caption?: string
  variants: {
    thumb: FamilyMediaVariant
    display: FamilyMediaVariant
    original?: FamilyMediaVariant
  }
}

export interface FamilyMediaAlbum {
  id: string
  title: string
  date?: string | null
  place?: string
  cover: string // relative to the album folder
  count: number
  items: FamilyMediaItem[]
  archive?: FamilyMediaVariant
}

export interface FamilyMediaAlbumManifest extends FamilyMediaAlbum {
  version: 1
  generatedAt: string
}

export interface FamilyMediaAlbumIndex {
  version: 1
  generatedAt: string
  albums: Omit<FamilyMediaAlbum, 'items' | 'place' | 'archive'>[]
}
