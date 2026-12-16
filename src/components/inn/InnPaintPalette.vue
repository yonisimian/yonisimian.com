<template>
  <div ref="root" class="palette relative flex items-center gap-1.5" @keydown.esc="open = false">
    <button
      type="button"
      class="toggle win95-tool win95-pressed p-1"
      :aria-expanded="open"
      aria-controls="inn-paint-colours"
      :aria-label="`Colour ${SWATCH_ORDER.indexOf(colour) + 1}. Show or hide colours`"
      title="Colours"
      @click="open = !open"
    >
      <span class="swatch" :style="{ background: `#${table[colour]}` }" />
    </button>
    <span class="current win95-pressed block size-8 shrink-0 p-1" aria-hidden="true">
      <span class="swatch" :style="{ background: `#${table[colour]}` }" />
    </span>
    <div
      id="inn-paint-colours"
      ref="panel"
      class="colours"
      :class="open && 'open'"
      :style="{ left: `${left}px` }"
    >
      <div role="radiogroup" aria-label="Colours" class="grid gap-px">
        <button
          v-for="(slot, index) in SWATCH_ORDER"
          :key="slot"
          type="button"
          role="radio"
          class="cell win95-pressed"
          :class="slot === colour && 'selected'"
          :aria-checked="slot === colour"
          :aria-label="`Colour ${index + 1}`"
          @click="choose(slot)"
        >
          <span class="block size-full" :style="{ background: `#${table[slot]}` }" />
        </button>
      </div>
      <label class="flex shrink-0 items-center gap-1 text-xs">
        <span class="view-as">View as</span>
        <select v-model="viewId" class="select px-1 py-0.5 text-xs">
          <option v-for="view in PALETTE_VIEWS" :key="view.id" :value="view.id">
            {{ view.name }}
          </option>
        </select>
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useDropdown } from '/@/composables/useDropdown'
import { PALETTE_VIEWS, SWATCH_ORDER } from '/@/inn/core/palette'

defineProps<{
  /** The current view's colour for every slot. */
  table: readonly string[]
}>()

const colour = defineModel<number>({ required: true })
const viewId = defineModel<string>('viewId', { required: true })

// Narrow screens fold the colours into a dropdown under the current one.
const { open, left } = useDropdown(useTemplateRef('root'), useTemplateRef('panel'))

function choose(slot: number): void {
  colour.value = slot
  open.value = false
}
</script>

<style scoped>
.swatch {
  display: block;
  width: 100%;
  height: 100%;
  border: 1px solid #000;
}
.cell {
  position: relative;
  padding: 2px;
}
.cell:focus-visible,
select:focus-visible {
  outline: 1px dotted #000;
  outline-offset: 1px;
}
.selected {
  outline: 2px solid #000;
  outline-offset: 0;
  z-index: 1;
}
.select {
  background: #fff;
  color: #000;
  box-shadow:
    inset -1px -1px #fff,
    inset 1px 1px #0a0a0a,
    inset -2px -2px #dfdfdf,
    inset 2px 2px #808080;
}

/* Wide: every colour in the bar, two rows of 16. */
@media (min-width: 900px) {
  .toggle {
    display: none;
  }
  .colours {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .grid {
    grid-template-columns: repeat(16, 1.25rem);
  }
  .cell {
    width: 1.25rem;
    height: 1.25rem;
  }
}

/* Narrow: a dropdown of four rows of 8, big enough for fingers. */
@media (max-width: 899px) {
  .current {
    display: none;
  }
  .colours {
    display: none;
    position: absolute;
    top: calc(100% + 0.375rem);
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.375rem;
    background: #c0c0c0;
    box-shadow:
      inset -1px -1px #0a0a0a,
      inset 1px 1px #dfdfdf,
      inset -2px -2px #808080,
      inset 2px 2px #fff;
  }
  .colours.open {
    display: flex;
  }
  .grid {
    grid-template-columns: repeat(8, 1.75rem);
  }
  .cell {
    width: 1.75rem;
    height: 1.75rem;
  }
}

/* Just wide enough for the inline colours; the select keeps its name. */
@media (min-width: 900px) and (max-width: 1119px) {
  .view-as {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
</style>
