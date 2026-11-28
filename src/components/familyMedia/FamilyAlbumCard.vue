<template>
  <RouterLink
    :to="`/family-media/${encodeURIComponent(album.id)}`"
    class="group relative block aspect-[4/3] overflow-hidden rounded-xl bg-black/10 shadow-md hover:shadow-xl transition-shadow"
  >
    <img
      :src="albumCoverUrl(album)"
      alt=""
      loading="lazy"
      class="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
    />
    <div
      class="absolute inset-x-0 bottom-0 flex flex-col gap-0.5 p-4 pt-16 text-light-900 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
    >
      <h2 class="text-lg font-semibold leading-tight">{{ album.title }}</h2>
      <p class="text-xs opacity-80">{{ details }}</p>
    </div>
  </RouterLink>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { albumCoverUrl, formatAlbumDate, plural } from '/@/functions/familyMedia'
import type { FamilyMediaAlbumIndex } from '/@/types/familyMedia'

const props = defineProps<{
  album: FamilyMediaAlbumIndex['albums'][number]
}>()

const details = computed(() =>
  [props.album.date && formatAlbumDate(props.album.date), plural(props.album.count, 'item')]
    .filter(Boolean)
    .join(' · ')
)
</script>
