<template>
  <main class="w-3xl max-w-[92vw] h-[100dvh] mx-auto pt-16 pb-4 flex flex-col gap-1">
    <header class="flex flex-col gap-2">
      <RouterLink
        to="/inn"
        class="w-fit flex items-center gap-1 text-sm opacity-60 hover:opacity-100 transition-opacity"
      >
        <span class="i-ph-caret-left-bold" aria-hidden="true" />
        The Inn
      </RouterLink>
      <div class="flex items-baseline justify-between gap-4">
        <h1 class="text-3xl font-semibold tracking-tight">Chat</h1>
        <p v-if="status === 'open' && here" class="text-sm opacity-60">
          {{ here === 1 ? 'Just you here (for now)' : `${here} here now` }}
        </p>
      </div>
    </header>

    <YGlassCard :blur="6" class="flex-1 min-h-0 flex flex-col">
      <div class="relative flex-1 min-h-0 flex flex-col">
        <InnChatLog class="flex-1 min-h-0" :messages :more :loadingOlder @older="loadOlder" />
        <YSpinner v-if="!loaded && status !== 'reload'" />
        <p
          v-if="loaded && !messages.length"
          class="absolute inset-0 grid place-items-center p-6 text-center opacity-60 pointer-events-none"
        >
          No messages yet. Be the first to say hi!
        </p>
      </div>
      <!-- Screen readers hear only new messages from others, not every history reload. -->
      <div role="log" aria-label="New messages" class="sr-only">
        <p v-for="message in announced" :key="message.id">{{ message.text }}</p>
      </div>

      <div class="p-3 border-t border-gray-500/15">
        <InnChatInput
          v-if="showInput"
          v-model="draft"
          :sending
          :connected="phase === 'open'"
          :notice
          :maxLength="DEFAULT_CHAT_LIMITS.maxCodePoints"
          :placeholder="PROMPTS[sentCount % PROMPTS.length]"
          @send="submit"
        />
        <!-- Always mounted: screen readers announce a live region's changes, not its arrival. -->
        <div
          role="status"
          class="flex flex-wrap items-center gap-3 opacity-80"
          :class="closedLine && ['px-1', showInput && 'pt-2']"
        >
          <template v-if="closedLine">
            <p>{{ closedLine }}</p>
            <button
              v-if="shownPhase === 'reload'"
              type="button"
              class="px-3 py-1 rounded-md bg-cyan-700 hover:bg-cyan-600 text-white transition-colors"
              @click="reload"
            >
              Refresh
            </button>
          </template>
        </div>
      </div>
    </YGlassCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useSeoMeta } from '@unhead/vue'
import { useInnSocket } from '/@/composables/useInnSocket'
import { checkMessage, DEFAULT_CHAT_LIMITS } from '/@/inn/core/chat'
import type {
  ChatClientMessage,
  ChatMessage,
  ChatRejectReason,
  ChatServerMessage,
  RoomState
} from '/@/inn/core/protocol'
import { formatInnTime } from '/@/functions/inn'

useSeoMeta({
  title: 'Chat',
  description: 'An anonymous little chat. Say hi to whoever is here.',
  robots: 'noindex'
})

type Notice = { text: string; tone: 'warn' | 'error' }

const REJECTIONS: Record<ChatRejectReason, Notice | null> = {
  empty: { text: 'Nothing visible to send.', tone: 'error' },
  long: { text: `Too long (${DEFAULT_CHAT_LIMITS.maxCodePoints} characters max).`, tone: 'error' },
  link: { text: "Links ain't allowed here, sorry.", tone: 'error' },
  repeated: { text: "That's been said a few times just now. Try something new?", tone: 'warn' },
  rate: { text: 'Easy there! Try again in a few sec.', tone: 'warn' },
  // The state line replaces the input for these.
  resting: null,
  full: null,
  readonly: null
}

// Each message you send brings up the next one.
const PROMPTS = [
  "Say hi to whoever's here",
  'Hello there! (General Kenobi?)',
  "How's the weather on your side?",
  "What's been on repeat lately?",
  'Coffee or tea? Choose wisely',
  'Got a dad joke? This is a safe space',
  'What are you working on these days?',
  'What are you binging these days?',
  'Free chatting? In this economy??'
]
const sentCount = ref(0)

const messages = shallowRef<(ChatMessage & { mine?: true })[]>([])
// Survives reconnects (which reload the history), not page reloads.
const mineIds = new Set<number>()
const withMine = (list: ChatMessage[]) =>
  list.map((message) => (mineIds.has(message.id) ? { ...message, mine: true as const } : message))
const loaded = ref(false)
const announced = shallowRef<ChatMessage[]>([])
const ANNOUNCED_KEPT = 5
const more = ref(false)
const loadingOlder = ref(false)
let olderRetry: ReturnType<typeof setTimeout> | undefined
const here = ref(0)
const roomState = shallowRef<RoomState>({ kind: 'open' })
const draft = ref('')
const sending = ref(false)
const notice = ref<Notice | null>(null)

const { status, send } = useInnSocket('chat', (data) => {
  if (typeof data !== 'string') return
  const message = JSON.parse(data) as ChatServerMessage
  switch (message.type) {
    case 'history': {
      const page = withMine(message.messages)
      if (!loadingOlder.value) announced.value = []
      messages.value = loadingOlder.value ? [...page, ...messages.value] : page
      more.value = message.more
      loadingOlder.value = false
      loaded.value = true
      break
    }
    case 'message': {
      const { id, sentAt, text, mine } = message
      messages.value = [...messages.value, { id, sentAt, text, mine }]
      if (mine) {
        mineIds.add(id)
        sending.value = false
        draft.value = ''
        sentCount.value++
      } else {
        announced.value = [...announced.value.slice(1 - ANNOUNCED_KEPT), { id, sentAt, text }]
      }
      break
    }
    case 'state':
      roomState.value = message.state
      scheduleReopen(message.state, message.now)
      break
    case 'here':
      here.value = message.count
      break
    case 'rejected':
      if (message.to === 'older') {
        // Keeps the spinner up: a reader parked at the top fires no scroll to ask again.
        if (message.reason === 'rate') {
          olderRetry = setTimeout(loadOlder, DEFAULT_CHAT_LIMITS.older.refillMs)
        } else {
          loadingOlder.value = false
        }
      } else {
        sending.value = false
        notice.value = REJECTIONS[message.reason]
      }
  }
})

const phase = computed(() => (status.value === 'open' ? roomState.value.kind : status.value))

// Once in, brief reconnects keep the input (and its focus); only sending waits.
const joined = ref(false)
const showInput = computed(
  () =>
    roomState.value.kind === 'open' &&
    (status.value === 'open' || (joined.value && status.value !== 'reload'))
)

// Quick reconnects (e.g. after a deletion: backoff plus Turnstile) shouldn't flash a status line.
const QUIET_MS = 3000
const isQuiet = (p: typeof phase.value) => p === 'connecting' || p === 'offline'
const shownPhase = ref<typeof phase.value>(phase.value)
let quietTimer: ReturnType<typeof setTimeout> | undefined
watch(phase, (next) => {
  if (!isQuiet(next) || !joined.value || isQuiet(shownPhase.value)) {
    clearTimeout(quietTimer)
    quietTimer = undefined
    shownPhase.value = next
  } else {
    // Retries flip between connecting and offline; keep the first deadline.
    quietTimer ??= setTimeout(() => {
      quietTimer = undefined
      shownPhase.value = phase.value
    }, QUIET_MS)
  }
})
onBeforeUnmount(() => clearTimeout(quietTimer))

const closedLine = computed(() => {
  const state = roomState.value
  switch (shownPhase.value) {
    case 'connecting':
      return 'Connecting…'
    case 'offline':
      return "Can't reach the chat right now. Trying again…"
    case 'reload':
      return 'The chat has been updated. Refresh the page to join in.'
    case 'crowded':
      return "Every seat is taken right now. You'll join as soon as one frees up."
    case 'ipCrowded':
      return "Too many chat tabs are open on your network. You'll join once one closes."
    case 'resting':
      return state.kind === 'resting'
        ? `The chat is resting after a busy day. It reopens on ${formatInnTime(state.until)}.`
        : ''
    case 'full':
      return 'The chat is full. Thanks for stopping by!'
    case 'readonly':
      return 'The chat is read-only for now. Thanks for stopping by!'
  }
  return ''
})

// A new connection starts over with fresh history and no pending requests.
watch(status, (next) => {
  if (next === 'open') joined.value = true
  else here.value = 0
  sending.value = false
  loadingOlder.value = false
  clearTimeout(olderRetry)
  notice.value = null
})

// A notice is about the text it was given; editing makes it stale.
watch(draft, () => (notice.value = null))

// The server never announces the end of a rest, so time it on the server's clock, not the visitor's.
let reopenTimer: ReturnType<typeof setTimeout> | undefined
function scheduleReopen(state: RoomState, serverNow: number): void {
  clearTimeout(reopenTimer)
  if (state.kind !== 'resting') return
  reopenTimer = setTimeout(() => (roomState.value = { kind: 'open' }), state.until - serverNow)
}
onBeforeUnmount(() => clearTimeout(reopenTimer))

function submit(): void {
  if (sending.value) return
  const recent = messages.value.map((message) => message.text)
  const check = checkMessage(draft.value, recent)
  if (!check.ok) {
    notice.value = REJECTIONS[check.reason]
    return
  }
  const frame: ChatClientMessage = { type: 'send', text: check.text }
  if (!send(JSON.stringify(frame))) return
  notice.value = null
  sending.value = true
}

// The log asks only while no page is loading, so this also serves as the retry.
function loadOlder(): void {
  const oldest = messages.value[0]
  if (!oldest) return
  const frame: ChatClientMessage = { type: 'older', before: oldest.id }
  loadingOlder.value = send(JSON.stringify(frame))
}
onBeforeUnmount(() => clearTimeout(olderRetry))

const reload = () => location.reload()
</script>
