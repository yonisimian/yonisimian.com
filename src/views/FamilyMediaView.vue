<template>
  <main class="w-full px-2 py-10 flex flex-col gap-4">
    <header class="flex flex-col gap-3">
      <RouterLink v-if="albumId" to="/family-media" class="text-sm opacity-70 hover:opacity-100">
        All albums
      </RouterLink>
      <h1 class="text-4xl font-bold">{{ album?.title ?? 'Family media' }}</h1>
      <p v-if="album" class="opacity-70">
        <span v-if="album.date">{{ album.date }} · </span>
        <span v-if="album.place">{{ album.place }} · </span>
        {{ album.count }} items
      </p>
      <a
        v-if="album?.archive"
        :href="albumAssetUrl(album.id, album.archive.url)"
        :download="`${album.id}.zip`"
        class="w-fit underline underline-offset-4"
      >
        Download album
      </a>
    </header>

    <p v-if="loading" role="status" aria-live="polite">Loading family media…</p>
    <div v-else-if="error" role="alert" class="flex flex-col gap-2">
      <p>{{ error }}</p>
      <p v-if="albumId" class="text-sm opacity-70">
        Check that the album manifest is uploaded, the media host allows browser GET requests from
        this site via CORS, and <code>VITE_FAMILY_MEDIA_BASE_URL</code> points to that host.
      </p>
      <p v-else class="text-sm opacity-70">
        Check that <code>albums.json</code> is uploaded, the media host allows browser GET requests
        from this site via CORS, and <code>VITE_FAMILY_MEDIA_BASE_URL</code> points to that host.
      </p>
    </div>

    <ul v-else-if="!album" class="grid gap-6 sm:grid-cols-2">
      <li v-for="entry in albums" :key="entry.id">
        <RouterLink
          :to="`/family-media/${encodeURIComponent(entry.id)}`"
          class="group block rounded-xl overflow-hidden shadow-lg bg-white/5 hover:shadow-2xl transition-shadow"
        >
          <div class="aspect-video overflow-hidden bg-black/10">
            <img
              :src="albumCoverUrl(entry)"
              :alt="entry.title"
              loading="lazy"
              class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
            />
          </div>
          <div class="p-4">
            <h2 class="text-xl font-semibold">{{ entry.title }}</h2>
            <p class="text-sm opacity-70">
              <span v-if="entry.date">{{ entry.date }} · </span>{{ entry.count }} items
            </p>
          </div>
        </RouterLink>
      </li>
      <li v-if="albums.length === 0" class="opacity-70">No albums are available.</li>
    </ul>

    <template v-else>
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
        <template #actions="{ item, index }">
          <a
            v-if="originalUrl(index)"
            :href="originalUrl(index)"
            :download="`${album.id}-${index + 1}`"
            target="_blank"
            rel="noopener noreferrer"
            class="underline underline-offset-4 opacity-85 hover:opacity-100"
          >
            Original
          </a>
          <span v-else class="sr-only">{{ item.alt }}</span>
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
  albumAssetUrl,
  albumCoverUrl,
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
const error = ref('')
const album = ref<FamilyMediaAlbumManifest | null>(null)
const albums = ref<FamilyMediaAlbumIndex['albums']>([])
const openIndex = ref<number | null>(null)
const mediaItems = computed(() => (album.value ? toMediaItems(album.value) : []))
const originalUrl = (index: number): string | undefined => {
  const currentAlbum = album.value
  const original = currentAlbum?.items[index]?.variants.original
  return currentAlbum && original ? albumAssetUrl(currentAlbum.id, original.url) : undefined
}

useSeoMeta({
  title: () => album.value?.title ?? 'Family media',
  description: () => album.value?.title ?? 'Family photo and video albums.',
  robots: 'noindex, nofollow'
})

watch(
  albumId,
  async (id, _previous, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    loading.value = true
    error.value = ''
    album.value = null
    albums.value = []
    openIndex.value = null

    try {
      if (id) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
          throw new Error('Album ID is invalid.')
        }
        const response = await fetch(familyMediaUrl(id, 'manifest.json'), {
          signal: controller.signal
        })
        if (!response.ok) throw new Error(`Album request failed (${response.status}).`)
        album.value = parseFamilyMediaManifest(await response.json(), id)
      } else {
        const response = await fetch(familyMediaUrl('albums.json'), { signal: controller.signal })
        if (!response.ok) throw new Error(`Album list request failed (${response.status}).`)
        albums.value = parseFamilyMediaAlbumIndex(await response.json()).albums
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      error.value =
        cause instanceof TypeError
          ? 'Unable to reach the media host. The request may be blocked by its CORS policy.'
          : cause instanceof Error
            ? cause.message
            : 'Unable to load family media.'
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  },
  { immediate: true }
)
</script>
