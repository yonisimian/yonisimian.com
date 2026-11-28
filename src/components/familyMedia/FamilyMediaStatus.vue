<template>
  <p v-if="loading" role="status" aria-live="polite" class="opacity-60">Loading…</p>
  <div v-else-if="error" role="alert" class="flex flex-col items-start gap-3">
    <p v-if="error === 'not-found'">{{ notFoundMessage }}</p>
    <template v-else>
      <p>Couldn't load the {{ subject }}. Please try again.</p>
      <button
        type="button"
        class="rounded-full border border-gray-500/40 px-4 py-2 text-sm hover:bg-gray-500/15 transition-colors"
        @click="emit('retry')"
      >
        Retry
      </button>
    </template>
  </div>
  <slot v-else />
</template>

<script setup lang="ts">
import type { FamilyMediaLoadError } from '/@/composables/useFamilyMediaFetch'

defineProps<{
  loading: boolean
  error: FamilyMediaLoadError | null
  subject: string
  notFoundMessage: string
}>()

const emit = defineEmits<{ retry: [] }>()
</script>
