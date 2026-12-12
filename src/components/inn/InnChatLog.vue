<template>
  <div class="relative flex flex-col">
    <div
      ref="scroller"
      class="flex-1 min-h-0 px-4 py-3 y-scrollbar overflow-y-auto overscroll-contain"
      @scroll.passive="onScroll"
    >
      <!-- Holds its height while more exist, so the spinner never shifts the messages. -->
      <div v-if="more" class="relative h-12">
        <YSpinner v-if="loadingOlder" />
      </div>
      <ol aria-label="Messages" :aria-busy="loadingOlder" class="flex flex-col gap-3">
        <li v-for="message in messages" :key="message.id" class="flex flex-col min-w-0">
          <p class="text-xs opacity-60">
            <time :datetime="new Date(message.sentAt).toISOString()">
              {{ formatInnTime(message.sentAt) }}
            </time>
            <span v-if="message.mine" class="ms-1">(you)</span>
          </p>
          <p dir="auto" class="break-words">{{ message.text }}</p>
        </li>
      </ol>
    </div>
    <button
      v-if="unseen"
      type="button"
      class="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-full bg-cyan-700 hover:bg-cyan-600 text-white text-sm px-3 py-1 shadow-md transition-colors"
      @click="jumpToLatest"
    >
      {{ unseen === 1 ? '1 new message' : `${unseen} new messages` }}
      <i class="i-ph-arrow-down" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import type { ChatMessage } from '/@/inn/core/protocol'
import { formatInnTime } from '/@/functions/inn'

const props = defineProps<{
  messages: (ChatMessage & { mine?: true })[]
  more: boolean
  loadingOlder: boolean
}>()

const emit = defineEmits<{ older: [] }>()

const scroller = useTemplateRef('scroller')
const STICKY_PX = 48
const PRELOAD_PX = 200
const unseen = ref(0)

const isAtBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_PX

function maybeLoadOlder(): void {
  const el = scroller.value
  if (el && props.more && !props.loadingOlder && el.scrollTop < PRELOAD_PX) emit('older')
}

function onScroll(): void {
  if (scroller.value && isAtBottom(scroller.value)) unseen.value = 0
  maybeLoadOlder()
}

function jumpToLatest(): void {
  const el = scroller.value
  if (!el) return
  const instant = matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollTo({ top: el.scrollHeight, behavior: instant ? 'auto' : 'smooth' })
}

// Measures before the DOM updates: new messages follow the bottom only if the reader was there
// (or sent them), and older ones are prepended without moving what is on screen.
watch(
  () => props.messages,
  (next, prev) => {
    const el = scroller.value
    if (!el) return
    const fromBottom = el.scrollHeight - el.scrollTop
    const sameFirst = prev.length > 0 && next[0]?.id === prev[0].id
    const sameLast = prev.length > 0 && next.at(-1)?.id === prev.at(-1)?.id
    // A reconnect after loading older pages also keeps the last message, but shrinks the list.
    const prepended = sameLast && !sameFirst && next.length > prev.length
    const appended = sameFirst && !sameLast ? next.slice(prev.length) : []
    const follow =
      !prepended && (isAtBottom(el) || !sameFirst || appended.some((message) => message.mine))
    if (follow) unseen.value = 0
    else unseen.value += appended.length
    void nextTick(() => {
      if (prepended) el.scrollTop = el.scrollHeight - fromBottom
      else if (follow) el.scrollTop = el.scrollHeight
      // A page that doesn't fill the view (or a reader still at the top) never fires a scroll.
      if (!sameFirst) maybeLoadOlder()
    })
  },
  { flush: 'pre' }
)
</script>
