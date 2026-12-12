<template>
  <form
    class="composer flex flex-col rounded-lg border border-gray-300 dark:border-blue-gray-600 transition"
    @submit.prevent="onSubmit"
  >
    <textarea
      ref="field"
      v-model="draft"
      rows="1"
      dir="auto"
      enterkeyhint="send"
      autocomplete="off"
      aria-label="Message"
      :aria-describedby="counterId"
      :placeholder
      :readonly="sending"
      class="y-scrollbar block w-full max-h-[6.5rem] resize-none bg-transparent px-3 pt-2 outline-none placeholder:opacity-60"
      @keydown.enter="onEnter"
    />
    <div class="flex items-end gap-3 px-2 pb-2">
      <p
        role="status"
        class="flex-1 min-w-0 flex items-center gap-1.5 px-1 text-sm"
        :class="notice && TONES[notice.tone].text"
      >
        <i v-if="notice" :class="TONES[notice.tone].icon" class="shrink-0" aria-hidden="true" />
        <span>{{ notice?.text }}</span>
      </p>
      <p :id="counterId" class="shrink-0 text-xs tabular-nums" :class="counterTone">
        {{ length }} / {{ maxLength }}
      </p>
      <button
        ref="sendButton"
        type="submit"
        class="shrink-0 px-3 py-1 rounded-md bg-cyan-700 enabled:hover:bg-cyan-600 text-white transition-colors disabled:opacity-50"
        :disabled="!canSend"
        @mousedown.prevent
      >
        Send
      </button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, onMounted, useId, useTemplateRef, watch } from 'vue'
import { codePoints, normaliseMessage } from '/@/inn/core/chat'

const props = defineProps<{
  sending: boolean
  /** While reconnecting, typing goes on but sending waits. */
  connected: boolean
  notice: { text: string; tone: 'warn' | 'error' } | null
  maxLength: number
  placeholder: string
}>()

const emit = defineEmits<{ send: [] }>()

const draft = defineModel<string>({ required: true })

const TONES = {
  warn: { text: 'text-amber-700 dark:text-amber-400', icon: 'i-ph-warning-circle' },
  error: { text: 'text-red-600 dark:text-red-400', icon: 'i-ph-x-circle' }
}
const COUNTER_MARGIN = 50
const length = computed(() => codePoints(normaliseMessage(draft.value)))
const counterTone = computed(() =>
  length.value > props.maxLength
    ? TONES.error.text
    : length.value > props.maxLength - COUNTER_MARGIN
      ? TONES.warn.text
      : 'opacity-60'
)
const canSend = computed(() => !props.sending && props.connected && draft.value.trim() !== '')
const counterId = useId()

// Line breaks become spaces when sent, so Enter always sends (unless it confirms an IME composition).
function onEnter(event: KeyboardEvent): void {
  // Safari's composition-confirming Enter has isComposing false; the deprecated keyCode 229 is its only tell.
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (canSend.value) emit('send')
}

const field = useTemplateRef('field')
const sendButton = useTemplateRef('sendButton')

// Send disables once the draft clears, which would drop keyboard focus (clicks never focus it).
function onSubmit(): void {
  if (document.activeElement === sendButton.value) field.value?.focus()
  emit('send')
}

function fitHeight(): void {
  const el = field.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}
onMounted(fitHeight)
watch(draft, fitHeight, { flush: 'post' })
</script>

<style scoped>
.composer:hover,
.composer:focus-within {
  border-color: #00d9ff;
}
.composer:focus-within {
  box-shadow: 0 0 4px #00d9ffaa;
}
.dark .composer:hover {
  box-shadow: 0 0 8px #00d9ffaa;
}
.dark .composer:focus-within {
  box-shadow: 0 0 8px #00d9ff;
}
</style>
