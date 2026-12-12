<template>
  <div
    class="overflow-hidden rounded-xl bg-sky-50/70 dark:bg-sky-100/10 shadow-md"
    :style="{ backdropFilter: `blur(${blur}px)` }"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
const { blur = 12 } = defineProps<{ blur?: number }>()
</script>
