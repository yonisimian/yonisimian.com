<template>
  <main class="mx-auto w-full max-w-7xl px-4 sm:px-6 py-12 flex flex-col gap-8">
    <header class="flex flex-col gap-4">
      <RouterLink
        to="/family-media"
        class="w-fit flex items-center gap-1 text-sm opacity-60 hover:opacity-100 transition-opacity"
      >
        <span class="i-ph-caret-left-bold" aria-hidden="true" />
        All albums
      </RouterLink>
      <div v-if="album" class="flex flex-wrap items-end justify-between gap-4">
        <div class="flex flex-col gap-1">
          <h1 class="text-3xl sm:text-4xl font-semibold tracking-tight">{{ album.title }}</h1>
          <p class="text-sm opacity-60">{{ details }}</p>
        </div>
        <a
          v-if="album.archive"
          :href="familyMediaUrl(album.id, album.archive.url)"
          :download="`${album.id}.zip`"
          class="flex items-center gap-2 rounded-full border border-gray-500/40 px-4 py-2 text-sm hover:bg-gray-500/15 transition-colors"
        >
          <span class="i-ph-download-simple-bold" aria-hidden="true" />
          Download all
          <span class="opacity-60">{{ formatBytes(album.archive.bytes) }}</span>
        </a>
      </div>
    </header>

    <FamilyMediaStatus
      :loading
      :error
      subject="album"
      notFoundMessage="This album doesn't exist."
      @retry="retry"
    >
      <template v-if="album">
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
              <span class="i-ph-download-simple-bold" aria-hidden="true" />
            </a>
          </template>
        </YLightbox>
      </template>
    </FamilyMediaStatus>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useSeoMeta } from '@unhead/vue'
import {
  FamilyMediaNotFoundError,
  fetchFamilyMediaJson,
  useFamilyMediaFetch
} from '/@/composables/useFamilyMediaFetch'
import {
  formatAlbumDate,
  formatBytes,
  isAlbumId,
  parseFamilyMediaManifest,
  plural,
  toMediaItems
} from '/@/functions/familyMedia'
import { familyMediaUrl } from '/@/functions/media'

const props = defineProps<{
  albumId: string
}>()

const {
  data: album,
  loading,
  error,
  retry
} = useFamilyMediaFetch(
  async (signal) => {
    const id = props.albumId
    if (!isAlbumId(id)) throw new FamilyMediaNotFoundError(`Invalid album ID: ${id}`)
    const json = await fetchFamilyMediaJson(familyMediaUrl(id, 'manifest.json'), signal)
    return parseFamilyMediaManifest(json, id)
  },
  () => props.albumId
)

const openIndex = ref<number | null>(null)
watch(
  () => props.albumId,
  () => (openIndex.value = null)
)

const mediaItems = computed(() => (album.value ? toMediaItems(album.value) : []))
const originalUrl = (index: number): string | undefined => {
  const original = album.value?.items[index]?.variants.original
  return album.value && original ? familyMediaUrl(album.value.id, original.url) : undefined
}

const details = computed(() => {
  if (!album.value) return ''
  const { date, place, items } = album.value
  const videos = items.filter((item) => item.type === 'video').length
  const photos = items.length - videos
  return [
    date && formatAlbumDate(date),
    place,
    photos && plural(photos, 'photo'),
    videos && plural(videos, 'video')
  ]
    .filter(Boolean)
    .join(' · ')
})

useSeoMeta({
  title: () => album.value?.title ?? 'Family albums',
  description: () => album.value?.title ?? 'Family photo and video albums.',
  robots: 'noindex, nofollow'
})
</script>
