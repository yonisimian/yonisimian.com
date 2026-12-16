import { nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'

const EDGE = 4

/**
 * A panel that drops down centred under `root`: closes on any press outside it, and while open
 * `left` places it (in px from `root`'s left edge), kept on screen.
 */
export function useDropdown(
  root: Readonly<Ref<HTMLElement | null>>,
  panel: Readonly<Ref<HTMLElement | null>>
) {
  const open = ref(false)
  const left = ref(0)

  const closeOutside = (event: PointerEvent) => {
    if (!root.value?.contains(event.target as Node)) open.value = false
  }
  watch(open, async (isOpen) => {
    if (!isOpen) return removeEventListener('pointerdown', closeOutside, true)
    addEventListener('pointerdown', closeOutside, true)
    await nextTick()
    if (!root.value || !panel.value) return
    const anchor = root.value.getBoundingClientRect()
    const width = panel.value.offsetWidth
    const centred = anchor.left + (anchor.width - width) / 2
    left.value = Math.max(EDGE, Math.min(centred, innerWidth - EDGE - width)) - anchor.left
  })
  onBeforeUnmount(() => removeEventListener('pointerdown', closeOutside, true))

  return { open, left }
}
