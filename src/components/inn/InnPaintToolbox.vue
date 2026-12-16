<template>
  <div role="toolbar" aria-label="Tools" class="flex items-center gap-0.5">
    <button
      v-for="(item, index) in PAINT_TOOLS"
      :key="item.id"
      type="button"
      class="win95-tool relative"
      :class="tool === item.id ? 'win95-pressed' : 'win95'"
      :aria-pressed="tool === item.id"
      :aria-label="item.label"
      :aria-keyshortcuts="`${index + 1}`"
      :title="`${item.label} (${index + 1})`"
      @click="tool = item.id"
    >
      <i :class="item.icon" aria-hidden="true" />
      <span class="hint" aria-hidden="true">{{ index + 1 }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { PAINT_TOOLS, type PaintTool } from '/@/functions/inn'

const tool = defineModel<PaintTool>({ required: true })
</script>

<style scoped>
.hint {
  display: none;
}
/* Only where there's a keyboard to press them on. */
@media (hover: hover) and (pointer: fine) {
  .hint {
    display: block;
    position: absolute;
    right: 3px;
    bottom: 2px;
    font-size: 9px;
    line-height: 1;
    color: #404040;
  }
}
</style>
