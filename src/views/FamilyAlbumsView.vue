<template>
  <main class="mx-auto w-full max-w-7xl px-4 sm:px-6 py-12 flex flex-col gap-8">
    <header class="flex flex-col gap-1">
      <h1 class="text-3xl sm:text-4xl font-semibold tracking-tight">Family albums</h1>
      <p v-if="albums?.length" class="text-sm opacity-60">{{ plural(albums.length, 'album') }}</p>
    </header>

    <FamilyMediaStatus
      :loading
      :error
      subject="albums"
      notFoundMessage="No albums yet."
      @retry="retry"
    >
      <ul v-if="albums?.length" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="album in albums" :key="album.id">
          <FamilyAlbumCard :album />
        </li>
      </ul>
      <p v-else class="opacity-60">No albums yet.</p>
    </FamilyMediaStatus>
  </main>
</template>

<script setup lang="ts">
import { useSeoMeta } from '@unhead/vue'
import { fetchFamilyMediaJson, useFamilyMediaFetch } from '/@/composables/useFamilyMediaFetch'
import { parseFamilyMediaAlbumIndex, plural } from '/@/functions/familyMedia'
import { familyMediaUrl } from '/@/functions/media'

useSeoMeta({
  title: 'Family albums',
  description: 'Family photo and video albums.',
  robots: 'noindex, nofollow'
})

const {
  data: albums,
  loading,
  error,
  retry
} = useFamilyMediaFetch(
  async (signal) =>
    parseFamilyMediaAlbumIndex(await fetchFamilyMediaJson(familyMediaUrl('albums.json'), signal))
      .albums
)
</script>
