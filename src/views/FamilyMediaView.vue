<template>
  <main class="mx-auto w-full max-w-7xl px-4 sm:px-6 py-12 flex flex-col gap-8">
    <header v-if="!albumId" class="flex flex-col gap-1">
      <h1 class="text-3xl sm:text-4xl font-semibold tracking-tight">Family albums</h1>
      <p v-if="!loading && !error && albums.length" class="text-sm opacity-60">
        {{ plural(albums.length, 'album') }}
      </p>
    </header>

    <header v-else class="flex flex-col gap-4">
      <RouterLink
        to="/family-media"
        class="w-fit flex items-center gap-1 text-sm opacity-60 hover:opacity-100 transition-opacity"
      >
        <svg
          viewBox="0 0 24 24"
          class="w-4 h-4"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        All albums
      </RouterLink>
      <div v-if="album" class="flex flex-wrap items-end justify-between gap-4">
        <div class="flex flex-col gap-1">
          <h1 class="text-3xl sm:text-4xl font-semibold tracking-tight">{{ album.title }}</h1>
          <p class="text-sm opacity-60">{{ albumDetails }}</p>
        </div>
        <a
          v-if="album.archive"
          :href="familyMediaUrl(album.id, album.archive.url)"
          :download="`${album.id}.zip`"
          class="flex items-center gap-2 rounded-full border border-gray-500/40 px-4 py-2 text-sm hover:bg-gray-500/15 transition-colors"
        >
          <svg
            viewBox="0 0 24 24"
            class="w-4 h-4"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
          </svg>
          Download all
          <span class="opacity-60">{{ formatBytes(album.archive.bytes) }}</span>
        </a>
      </div>
    </header>

    <p v-if="loading" role="status" aria-live="polite" class="opacity-60">Loading…</p>
    <div v-else-if="error" role="alert" class="flex flex-col items-start gap-3">
      <p v-if="error === 'not-found'">This album doesn't exist.</p>
      <template v-else>
        <p>Couldn't load the {{ albumId ? 'album' : 'albums' }}. Please try again.</p>
        <button
          type="button"
          class="rounded-full border border-gray-500/40 px-4 py-2 text-sm hover:bg-gray-500/15 transition-colors"
          @click="attempt++"
        >
          Retry
        </button>
      </template>
    </div>

    <template v-else-if="!albumId">
      <ul v-if="albums.length" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="entry in albums" :key="entry.id">
          <RouterLink
            :to="`/family-media/${encodeURIComponent(entry.id)}`"
            class="group relative block aspect-[4/3] overflow-hidden rounded-xl bg-black/10 shadow-md hover:shadow-xl transition-shadow"
          >
            <img
              :src="albumCoverUrl(entry)"
              alt=""
              loading="lazy"
              class="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
            />
            <div
              class="absolute inset-x-0 bottom-0 flex flex-col gap-0.5 p-4 pt-16 text-light-900 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
            >
              <h2 class="text-lg font-semibold leading-tight">{{ entry.title }}</h2>
              <p class="text-xs opacity-80">
                {{
                  [entry.date && formatDate(entry.date), plural(entry.count, 'item')]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </p>
            </div>
          </RouterLink>
        </li>
      </ul>
      <p v-else class="opacity-60">No albums yet.</p>
    </template>

    <template v-else-if="album">
      <article class="w-full">
        <YMediaGrid :items="mediaItems">
          <template #default="{ item, index }">
            <button
              type="button"
              class="block w-full h-full cursor-zoom-in transition-opacity hover:opacity-85"
              :aria-label="`Open ${item.type} ${index + 1}: ${item.alt}`"
              @click="openIndex = index"
            >
              <YMediaItem :item variant="thumb" />
            </button>
          </template>
        </YMediaGrid>
      </article>
      <YLightbox v-model="openIndex" :items="mediaItems">
        <template #actions="{ index, buttonClass }">
          <a
            v-if="originalUrl(index)"
            :href="originalUrl(index)"
            :download="`${album.id}-${index + 1}`"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Download original"
            title="Download original"
            :class="buttonClass"
          >
            <svg
              viewBox="0 0 24 24"
              class="w-5 h-5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
            </svg>
          </a>
        </template>
      </YLightbox>
    </template>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useSeoMeta } from '@unhead/vue'
import {
  albumCoverUrl,
  isAlbumId,
  parseFamilyMediaAlbumIndex,
  parseFamilyMediaManifest,
  toMediaItems
} from '/@/functions/familyMedia'
import { familyMediaUrl } from '/@/functions/media'
import type { FamilyMediaAlbumIndex, FamilyMediaAlbumManifest } from '/@/types/familyMedia'

const route = useRoute()
const albumId = computed(() => {
  const param = route.params.albumId
  return typeof param === 'string' ? param : null
})
const loading = ref(true)
const error = ref<'not-found' | 'failed' | null>(null)
const attempt = ref(0)
const album = ref<FamilyMediaAlbumManifest | null>(null)
const albums = ref<FamilyMediaAlbumIndex['albums']>([])
const openIndex = ref<number | null>(null)
const mediaItems = computed(() => (album.value ? toMediaItems(album.value) : []))
const originalUrl = (index: number): string | undefined => {
  const currentAlbum = album.value
  const original = currentAlbum?.items[index]?.variants.original
  return currentAlbum && original ? familyMediaUrl(currentAlbum.id, original.url) : undefined
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`
const formatDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  })
const formatBytes = (bytes: number) => {
  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1000)), 3)
  return `${(bytes / 1000 ** exponent).toFixed(exponent > 1 ? 1 : 0)} ${units[exponent]}`
}
const albumDetails = computed(() => {
  const current = album.value
  if (!current) return ''
  const videos = current.items.filter((item) => item.type === 'video').length
  const photos = current.items.length - videos
  return [
    current.date && formatDate(current.date),
    current.place,
    photos && plural(photos, 'photo'),
    videos && plural(videos, 'video')
  ]
    .filter(Boolean)
    .join(' · ')
})

useSeoMeta({
  title: () => album.value?.title ?? 'Family media',
  description: () => album.value?.title ?? 'Family photo and video albums.',
  robots: 'noindex, nofollow'
})

class NotFoundError extends Error {}

watch(
  [albumId, attempt],
  async ([id], _previous, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    loading.value = true
    error.value = null
    album.value = null
    albums.value = []
    openIndex.value = null

    try {
      if (id) {
        if (!isAlbumId(id)) throw new NotFoundError(`Invalid album ID: ${id}`)
        const response = await fetch(familyMediaUrl(id, 'manifest.json'), {
          signal: controller.signal
        })
        if (response.status === 404) throw new NotFoundError(`No manifest for album ${id}`)
        if (!response.ok) throw new Error(`Album request failed (${response.status})`)
        album.value = parseFamilyMediaManifest(await response.json(), id)
      } else {
        const response = await fetch(familyMediaUrl('albums.json'), { signal: controller.signal })
        if (!response.ok) throw new Error(`Album list request failed (${response.status})`)
        albums.value = parseFamilyMediaAlbumIndex(await response.json()).albums
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      console.error('Family media failed to load:', cause)
      error.value = cause instanceof NotFoundError ? 'not-found' : 'failed'
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  },
  { immediate: true }
)
</script>
