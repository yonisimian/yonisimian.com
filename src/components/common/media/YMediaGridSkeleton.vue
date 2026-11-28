<template>
  <YMediaGrid :items="placeholders" class="animate-pulse opacity-50" aria-hidden="true">
    <template #default>
      <div class="w-full h-full bg-gray-300 dark:bg-gray-700" />
    </template>
  </YMediaGrid>
</template>

<script setup lang="ts">
const ratios = [
  1.5, 0.75, 1.33, 1, 1.78, 0.66, 1.5, 1.33, 0.75, 1.5, 1, 1.78, 0.75, 1.33, 1.5, 0.66
]
const placeholders = ratios.map((ratio) => ({
  width: ratio >= 1 ? 100 : 75,
  height: ratio >= 1 ? 100 / ratio : 100
}))
</script>
