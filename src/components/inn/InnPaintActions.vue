<template>
  <div ref="root" class="actions relative flex items-center" @keydown.esc="open = false">
    <button
      type="button"
      class="toggle win95-tool"
      :class="open ? 'win95-pressed' : 'win95'"
      :aria-expanded="open"
      aria-controls="inn-paint-actions"
      aria-label="More"
      title="More"
      @click="open = !open"
    >
      <i class="i-ph-dots-three-bold" aria-hidden="true" />
    </button>
    <div
      id="inn-paint-actions"
      ref="panel"
      class="panel items-center gap-0.5"
      :class="open && 'open'"
      :style="{ left: `${left}px` }"
    >
      <button
        type="button"
        class="win95-tool win95"
        aria-label="Zoom out"
        aria-keyshortcuts="-"
        title="Zoom out (-)"
        :disabled="zoom === ZOOM_STEPS[0]"
        @click="zoom = stepZoom(zoom, -1)"
      >
        <i class="i-ph-magnifying-glass-minus" aria-hidden="true" />
      </button>
      <output class="w-8 text-center text-xs tabular-nums" aria-label="Zoom">{{ zoom }}×</output>
      <button
        type="button"
        class="win95-tool win95"
        aria-label="Zoom in"
        aria-keyshortcuts="+"
        title="Zoom in (+)"
        :disabled="zoom === ZOOM_STEPS.at(-1)"
        @click="zoom = stepZoom(zoom, 1)"
      >
        <i class="i-ph-magnifying-glass-plus" aria-hidden="true" />
      </button>
      <span class="win95-divider" aria-hidden="true" />
      <button
        type="button"
        class="win95-tool win95"
        aria-label="Save as PNG"
        aria-keyshortcuts="Control+S Meta+S"
        title="Save as PNG (Ctrl+S)"
        :disabled="!canSave"
        @click="save"
      >
        <i class="i-ph-download-simple" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useDropdown } from '/@/composables/useDropdown'
import { stepZoom, ZOOM_STEPS } from '/@/functions/inn'

defineProps<{ canSave: boolean }>()
const emit = defineEmits<{ save: [] }>()
const zoom = defineModel<number>('zoom', { required: true })

// Narrow screens fold these behind a "More" button.
const { open, left } = useDropdown(useTemplateRef('root'), useTemplateRef('panel'))

function save(): void {
  open.value = false
  emit('save')
}
</script>

<style scoped>
@media (min-width: 640px) {
  .toggle {
    display: none;
  }
  .panel {
    display: flex;
  }
}

@media (max-width: 639px) {
  .panel {
    display: none;
    position: absolute;
    top: calc(100% + 0.375rem);
    padding: 0.375rem;
    background: #c0c0c0;
    box-shadow:
      inset -1px -1px #0a0a0a,
      inset 1px 1px #dfdfdf,
      inset -2px -2px #808080,
      inset 2px 2px #fff;
  }
  .panel.open {
    display: flex;
  }
}
</style>
