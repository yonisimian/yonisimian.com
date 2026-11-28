<template>
  <Teleport to="body">
    <div
      v-if="index !== null"
      ref="dialog"
      class="fixed inset-0 z-50 bg-black/80 backdrop-blur-md text-light-900 select-none"
      role="dialog"
      aria-modal="true"
    >
      <div
        class="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-4 py-2 text-sm bg-gradient-to-b from-black/60 to-transparent"
      >
        <span class="tabular-nums opacity-85">{{ index + 1 }} / {{ items.length }}</span>
        <div class="flex items-center gap-2">
          <slot name="actions" :item="items[index]" :index :buttonClass="TOOLBAR_BUTTON" />
          <button
            v-if="items.length > 1"
            type="button"
            :aria-label="isPlaying ? 'Pause slideshow' : 'Play slideshow'"
            :title="isPlaying ? 'Pause slideshow' : 'Play slideshow'"
            :aria-pressed="isPlaying"
            :class="TOOLBAR_BUTTON"
            @click="isPlaying = !isPlaying"
          >
            <span :class="isPlaying ? 'i-ph-pause-fill' : 'i-ph-play-fill'" aria-hidden="true" />
          </button>
          <button
            ref="closeButton"
            type="button"
            aria-label="Close"
            title="Close"
            :class="TOOLBAR_BUTTON"
            @click="index = null"
          >
            <span class="i-ph-x-bold" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p
        v-if="autoplayMessage"
        class="absolute inset-x-4 top-14 z-10 mx-auto w-fit rounded bg-black/70 px-3 py-2 text-sm"
        role="status"
        aria-live="polite"
      >
        {{ autoplayMessage }}
      </p>
      <YCarousel
        height="100%"
        :items
        :modelValue="index"
        :renderWindow="1"
        :transition="wrapping ? 0 : isPlaying ? 1000 : 300"
        @update:modelValue="index = $event"
      >
        <template #slide="{ item, isActive }">
          <YMediaItem
            :item
            variant="full"
            :active="isActive"
            :autoplay="isPlaying && item.type === 'video'"
            @ended="advanceAfterVideo"
            @autoplay-blocked="
              autoplayMessage = 'Video autoplay was blocked. Use the video controls to play it.'
            "
          />
        </template>
        <template #navigation="{ prev, next }">
          <button
            v-if="index > 0"
            type="button"
            aria-label="Previous"
            :class="[NAV_BUTTON, 'left-2']"
            @click="prev"
          >
            <span class="i-ph-caret-left-bold text-lg" aria-hidden="true" />
          </button>
          <button
            v-if="index < items.length - 1"
            type="button"
            aria-label="Next"
            :class="[NAV_BUTTON, 'right-2']"
            @click="next"
          >
            <span class="i-ph-caret-right-bold text-lg" aria-hidden="true" />
          </button>
        </template>
      </YCarousel>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useFreezeScroll } from '/@/composables/useFreezeScroll'
import { useSlideshow } from '/@/composables/useSlideshow'
import type { MediaItem } from '/@/types/media'

const props = defineProps<{
  items: MediaItem[]
}>()

defineSlots<{
  actions(props: { item: MediaItem | undefined; index: number; buttonClass: string }): unknown
}>()

const TOOLBAR_BUTTON =
  'w-9 h-9 flex items-center justify-center rounded-full text-lg text-inherit bg-black/40 hover:bg-black/70 transition-colors'
const NAV_BUTTON =
  'absolute top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full bg-black/40 hover:bg-black/70 transition-colors'

// Index of the open item, or null when closed
const index = defineModel<number | null>({ required: true })
const { isPlaying, wrapping, advanceAfterVideo } = useSlideshow(index, () => props.items)
const autoplayMessage = ref('')

const dialog = useTemplateRef<HTMLDivElement>('dialog')
const closeButton = useTemplateRef<HTMLButtonElement>('closeButton')
const { freezeScroll, unfreezeScroll } = useFreezeScroll()

let opener: HTMLElement | null = null
watch(
  () => index.value !== null,
  async (open) => {
    if (!open) {
      autoplayMessage.value = ''
      unfreezeScroll()
      opener?.focus()
      return
    }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    freezeScroll()
    await nextTick()
    closeButton.value?.focus()
  }
)

watch([index, isPlaying], () => (autoplayMessage.value = ''))

const trapFocus = (e: KeyboardEvent) => {
  const focusables = [
    ...(dialog.value?.querySelectorAll<HTMLElement>(
      'button, a[href], video[controls]:not([tabindex="-1"])'
    ) ?? [])
  ]
  if (!focusables.length) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const current = document.activeElement
  const inside = current instanceof Node && dialog.value?.contains(current)
  if (e.shiftKey && (!inside || current === first)) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && (!inside || current === last)) {
    e.preventDefault()
    first.focus()
  }
}

onUnmounted(() => index.value !== null && unfreezeScroll())

useEventListener(window, 'keydown', (e: KeyboardEvent) => {
  if (index.value === null) return
  if (e.key === 'Tab') trapFocus(e)
  else if (e.key === 'Escape') index.value = null
  else if (e.key === 'ArrowLeft' && index.value > 0) index.value--
  else if (e.key === 'ArrowRight' && index.value < props.items.length - 1) index.value++
})
</script>
