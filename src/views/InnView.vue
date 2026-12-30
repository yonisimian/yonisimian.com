<template>
  <main class="mx-auto w-full max-w-7xl px-4 sm:px-6 py-12 flex flex-col gap-8">
    <header class="flex flex-col gap-1">
      <h1 class="text-3xl sm:text-4xl font-semibold tracking-tight">The Inn</h1>
      <p class="text-sm opacity-60">A place to stop by, say hi, and leave your mark.</p>
    </header>

    <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="room in rooms" :key="room.to">
        <RouterLink
          :to="room.to"
          class="h-full flex items-center gap-4 p-5 rounded-xl bg-black/5 dark:bg-white/5 text-inherit hover:text-inherit shadow-md hover:shadow-xl transition-shadow"
        >
          <i :class="room.icon" class="shrink-0 text-3xl text-cyan-500" aria-hidden="true" />
          <div class="flex flex-col gap-0.5">
            <h2 class="text-lg font-semibold leading-tight">{{ room.title }}</h2>
            <p class="text-sm opacity-60">{{ room.description }}</p>
          </div>
        </RouterLink>
      </li>
    </ul>
  </main>
</template>

<script setup lang="ts">
import { useSeoMeta } from '@unhead/vue'

useSeoMeta({
  title: 'The Inn',
  description: 'An anonymous chat and a shared pixel wall. Stop by, say hi, and leave your mark.'
})

const rooms = [
  {
    to: '/inn/chat',
    icon: 'i-ph-chat-circle-dots',
    title: 'Chat',
    description: 'Say hi to whoever is here.'
  },
  {
    to: '/inn/paint',
    icon: 'i-ph-paint-brush',
    title: 'Paint',
    description: 'One shared pixel wall. Draw on it together.'
  }
]
</script>
