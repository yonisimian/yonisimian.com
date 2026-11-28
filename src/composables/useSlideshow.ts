import { ref, watch, type Ref } from 'vue'
import type { MediaItem } from '/@/types/media'

const PHOTO_DURATION_MS = 5000

export function useSlideshow(index: Ref<number | null>, items: () => MediaItem[]) {
  const isPlaying = ref(false)
  // True for the frame in which the last slide jumps back to the first
  const wrapping = ref(false)

  const advance = () => {
    const current = index.value
    if (current === null || items().length < 2) return
    if (current < items().length - 1) {
      index.value = current + 1
      return
    }
    wrapping.value = true
    index.value = 0
    requestAnimationFrame(() => requestAnimationFrame(() => (wrapping.value = false)))
  }

  const advanceAfterVideo = () => {
    if (isPlaying.value) advance()
  }

  watch([isPlaying, index, () => items().length], ([playing, current, count], _, onCleanup) => {
    if (current === null || count < 2) {
      isPlaying.value = false
      return
    }
    // Videos advance when they end instead of on a timer
    if (!playing || items()[current]?.type === 'video') return
    const timeout = window.setTimeout(advance, PHOTO_DURATION_MS)
    onCleanup(() => window.clearTimeout(timeout))
  })

  return { isPlaying, wrapping, advanceAfterVideo }
}
