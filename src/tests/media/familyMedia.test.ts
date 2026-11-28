import { describe, expect, it, vi } from 'vitest'
import {
  albumCoverUrl,
  parseFamilyMediaAlbumIndex,
  parseFamilyMediaManifest,
  toMediaItems
} from '/@/functions/familyMedia'
import { familyMediaUrl } from '/@/functions/media'

vi.stubEnv('VITE_FAMILY_MEDIA_BASE_URL', 'https://media.test')

const manifest = {
  version: 1,
  generatedAt: '2026-11-20T00:00:00Z',
  id: 'crete2015compressed',
  title: 'Crete 2015',
  count: 1,
  cover: 'thumbs/photo.webp',
  items: [
    {
      id: 'photo',
      type: 'photo',
      width: 960,
      height: 1280,
      caption: 'Beach',
      variants: {
        thumb: { url: 'thumbs/photo.webp', bytes: 1200 },
        display: { url: 'web/photo.webp', bytes: 5000 }
      }
    }
  ]
}

describe('family media manifests', () => {
  it('validates a manifest and adapts photos to the shared media model', () => {
    const album = parseFamilyMediaManifest(manifest, manifest.id)

    expect(toMediaItems(album)).toEqual([
      {
        type: 'photo',
        src: familyMediaUrl('crete2015compressed', 'web/photo.webp'),
        thumb: familyMediaUrl('crete2015compressed', 'thumbs/photo.webp'),
        width: 960,
        height: 1280,
        alt: 'Beach'
      }
    ])
  })

  it('rejects mismatched album IDs and unsafe asset paths', () => {
    expect(() => parseFamilyMediaManifest(manifest, 'another-album')).toThrow()
    expect(() =>
      parseFamilyMediaManifest(
        {
          ...manifest,
          items: [
            {
              ...manifest.items[0],
              variants: {
                ...manifest.items[0].variants,
                display: { url: 'https://example.com/image.webp', bytes: 1 }
              }
            }
          ]
        },
        manifest.id
      )
    ).toThrow()
  })

  it('accepts generated album indexes with a null date and prefixes covers with album ID', () => {
    const index = parseFamilyMediaAlbumIndex({
      version: 1,
      generatedAt: '2026-11-20T00:00:00Z',
      albums: [
        {
          id: 'crete2015compressed',
          title: 'Crete 2015',
          date: null,
          cover: 'crete2015compressed/thumbs/photo.webp',
          count: 1
        }
      ]
    })

    expect(albumCoverUrl(index.albums[0])).toBe(
      familyMediaUrl('crete2015compressed/thumbs/photo.webp')
    )
  })

  it('refuses to build URLs without a configured media host', () => {
    vi.stubEnv('VITE_FAMILY_MEDIA_BASE_URL', '')
    expect(() => familyMediaUrl('albums.json')).toThrow('VITE_FAMILY_MEDIA_BASE_URL is not set')
    vi.stubEnv('VITE_FAMILY_MEDIA_BASE_URL', 'https://media.test')
  })
})
