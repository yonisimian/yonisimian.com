<template>
  <main class="fixed inset-0 z-10 select-none text-black">
    <h1 class="sr-only">Paint</h1>
    <InnPaintWall
      ref="wallView"
      v-model:zoom="zoom"
      :wall="replica.displayed"
      :colours
      :tool
      :canDraw
      :drying
      @drawStart="drawStart"
      @drawMove="addPoint"
      @drawEnd="drawEnd"
      @pick="pick"
    />

    <div v-if="!hasWall && status !== 'reload'" class="fixed inset-0 z-20 pointer-events-none">
      <YSpinner />
    </div>

    <header class="bar win95 fixed inset-x-0 top-0 z-20 flex items-center gap-0.5">
      <RouterLink to="/inn" class="win95 win95-tool" aria-label="Leave the wall" title="Leave">
        <i class="i-ph-arrow-left" aria-hidden="true" />
      </RouterLink>
      <span class="win95-divider" aria-hidden="true" />
      <InnPaintToolbox v-model="tool" />
      <span class="win95-divider" aria-hidden="true" />
      <InnPaintPalette v-model="colour" v-model:viewId="viewId" :table />
      <InnPaintActions v-model:zoom="zoom" class="ml-auto" :canSave="hasWall" @save="save" />
      <template v-if="status === 'open' && here">
        <span class="win95-divider" aria-hidden="true" />
        <p class="flex shrink-0 cursor-default items-center gap-1 px-1.5 text-sm text-[#404040]">
          <i class="i-ph-users" aria-hidden="true" />
          <span class="here-short" aria-hidden="true">{{ here }}</span>
          <span class="here-long">
            {{ here === 1 ? 'Just you here (for now)' : `${here} here now` }}
          </span>
        </p>
      </template>

      <!-- Always mounted: screen readers announce a live region's changes, not its arrival. -->
      <div
        role="status"
        class="absolute left-1/2 top-full mt-2 max-w-[calc(100vw-1rem)] w-max -translate-x-1/2"
      >
        <div v-if="closedLine" class="win95 flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
          <p>{{ closedLine }}</p>
          <button
            v-if="shownPhase === 'reload'"
            type="button"
            class="win95 px-3 py-0.5"
            @click="reload"
          >
            Refresh
          </button>
        </div>
      </div>
    </header>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useSeoMeta } from '@unhead/vue'
import { useInnSocket } from '/@/composables/useInnSocket'
import {
  decodeWall,
  FRAMES,
  INK,
  MAX_STROKE_POINTS,
  PaintReplica,
  PAPER,
  STROKE_BATCH_MS,
  strokeBounds,
  strokeInk,
  WALL_SIZE,
  type Bounds,
  type Stroke
} from '/@/inn/core/paint'
import { ENDESGA_32, PALETTE_VIEWS, SWATCH_ORDER, viewTable } from '/@/inn/core/palette'
import type { PaintClientMessage, PaintServerMessage, PaintState } from '/@/inn/core/protocol'
import { TokenBucket } from '/@/inn/core/rateLimit'
import { PAINT_TOOLS, stepZoom, type PaintTool } from '/@/functions/inn'

useSeoMeta({
  title: 'Paint',
  description: 'One shared wall of pixels. Draw something for whoever comes next.',
  robots: 'noindex'
})

const replica = new PaintReplica()
const wallView = useTemplateRef('wallView')
const invalidate = (bounds?: Bounds) => wallView.value?.invalidate(bounds)

const hasWall = ref(false)
/** Whether the wall shown is the current connection's; false while reconnecting. */
const synced = ref(false)
const paintState = shallowRef<PaintState>({ kind: 'open' })
const here = ref(0)
const tool = ref<PaintTool>('pencil')
const zoom = ref(8)
const colour = ref(ENDESGA_32.indexOf('181425'))

const VIEW_KEY = 'innPaintView'
const savedView = localStorage.getItem(VIEW_KEY)
const viewId = ref(
  PALETTE_VIEWS.some((view) => view.id === savedView) ? savedView! : PALETTE_VIEWS[0].id
)
watch(viewId, (id) => localStorage.setItem(VIEW_KEY, id))
const table = computed(() =>
  viewTable(PALETTE_VIEWS.find((view) => view.id === viewId.value) ?? PALETTE_VIEWS[0])
)
// ImageData's bytes are RGBA; read as little-endian 32-bit words, that's 0xAABBGGRR.
const colours = computed(() =>
  Uint32Array.from(table.value, (hex) => {
    const n = parseInt(hex, 16)
    return (0xff000000 | ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16)) >>> 0
  })
)

// Strokes go out in batches; the server takes the same ink and frames from the IP.
const ink = new TokenBucket(INK, Date.now())
const frames = new TokenBucket(FRAMES, Date.now())
/** Out of ink: drawing pauses until a tenth of the bucket is back. */
const drying = ref(false)
const DRY_UNTIL = INK.capacity / 10
let dryTimer: ReturnType<typeof setTimeout> | undefined

/** The newest stroke, still growing: always the replica's last unanswered one. */
let batch: Stroke | null = null
let batchTimer: ReturnType<typeof setTimeout> | undefined
/** Held down on the wall. */
let penDown = false
/** The last point drawn; `null` when the next point starts afresh. */
let pen: { x: number; y: number } | null = null
let strokeColour = colour.value

const { status, send } = useInnSocket('paint', (data) => {
  if (typeof data !== 'string') {
    const wall = decodeWall(new Uint8Array(data))
    if (!wall) return
    replica.reset(wall)
    dropBatch()
    synced.value = true
    hasWall.value = true
    invalidate()
    return
  }
  const message = JSON.parse(data) as PaintServerMessage
  switch (message.type) {
    case 'stroke':
      if (message.mine) {
        replica.confirm()
      } else {
        const stroke = { c: message.c, p: message.p }
        replica.remote(stroke)
        invalidate(strokeBounds(stroke))
      }
      break
    case 'rejected': {
      const stroke = replica.reject()
      if (stroke) invalidate(strokeBounds(stroke))
      if (message.reason === 'ink') {
        const now = Date.now()
        ink.take(ink.level(now), now)
        startDrying()
      }
      break
    }
    case 'state':
      paintState.value = message.state
      if (message.state.kind !== 'open') drawEnd()
      break
    case 'here':
      here.value = message.count
  }
})

const canDraw = computed(
  () => status.value === 'open' && synced.value && paintState.value.kind === 'open'
)

// A new connection sends a fresh wall; until then nothing drawn could be sent.
watch(status, (next) => {
  if (next === 'open') return
  synced.value = false
  here.value = 0
  drawEnd()
  dropBatch()
})

function startDrying(): void {
  drying.value = true
  clearTimeout(dryTimer)
  dryTimer = setTimeout(
    () => (drying.value = false),
    Math.max(0, DRY_UNTIL - ink.level(Date.now())) * INK.refillMs
  )
}

function sendBatch(): void {
  clearTimeout(batchTimer)
  if (!batch) return
  const stroke = batch
  batch = null
  const now = Date.now()
  ink.take(strokeInk(stroke), now)
  frames.take(1, now)
  const frame: PaintClientMessage = { type: 'stroke', ...stroke }
  // A failed send means the socket is going; the next wall replaces the stroke.
  send(JSON.stringify(frame))
}

function dropBatch(): void {
  clearTimeout(batchTimer)
  batch = null
  pen = null
}

function liftPen(): void {
  sendBatch()
  pen = null
}

const isOnWall = (x: number, y: number) => x >= 0 && y >= 0 && x < WALL_SIZE && y < WALL_SIZE

function addPoint(x: number, y: number): void {
  if (!penDown) return
  // Leaving the wall or running dry pauses the line; it picks up again wherever it comes back.
  if (!isOnWall(x, y) || drying.value) return liftPen()
  if (pen?.x === x && pen.y === y) return
  if (
    batch &&
    (batch.p.length >= 2 * MAX_STROKE_POINTS ||
      strokeInk({ c: batch.c, p: [...batch.p, x, y] }) > INK.capacity)
  ) {
    sendBatch()
  }
  const p = batch ? [...batch.p, x, y] : pen ? [pen.x, pen.y, x, y] : [x, y]
  if (strokeInk({ c: strokeColour, p }) > ink.level(Date.now())) {
    startDrying()
    return liftPen()
  }
  if (batch) {
    replica.extend(batch, x, y)
  } else {
    batch = { c: strokeColour, p }
    replica.draw(batch)
    batchTimer = setTimeout(sendBatch, STROKE_BATCH_MS)
  }
  invalidate(strokeBounds({ c: strokeColour, p: pen ? [pen.x, pen.y, x, y] : [x, y] }))
  pen = { x, y }
}

function drawStart(x: number, y: number): void {
  // A new stroke needs a frame to spare, so a burst of clicks never trips the server's limit.
  if (!canDraw.value || frames.level(Date.now()) < 2) return
  penDown = true
  pen = null
  strokeColour = tool.value === 'eraser' ? PAPER : colour.value
  addPoint(x, y)
}

function drawEnd(): void {
  liftPen()
  penDown = false
}

function pick(slot: number): void {
  colour.value = slot
  tool.value = 'pencil'
}

onBeforeUnmount(() => {
  clearTimeout(batchTimer)
  clearTimeout(dryTimer)
})

// Each wall pixel becomes a block, so viewers that smooth small images keep it crisp.
const SAVE_SCALE = 4

async function save(): Promise<void> {
  const image = new ImageData(WALL_SIZE, WALL_SIZE)
  const pixels = new Uint32Array(image.data.buffer)
  const shown = colours.value
  replica.displayed.forEach((slot, i) => (pixels[i] = shown[slot]))
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = WALL_SIZE * SAVE_SCALE
  const context = canvas.getContext('2d')
  if (!context) return
  context.imageSmoothingEnabled = false
  context.drawImage(await createImageBitmap(image), 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `inn-paint-${new Date().toISOString().slice(0, 10)}.png`
  link.click()
  // Some browsers start the download only after this task.
  setTimeout(() => URL.revokeObjectURL(link.href))
}

function onKey(event: KeyboardEvent): void {
  const key = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && key === 's') {
    event.preventDefault()
    if (hasWall.value) void save()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.target instanceof Element && event.target.closest('input, select, textarea')) return
  // By physical key, so layouts that need Shift for digits (e.g. AZERTY) still work.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1]
  const next = digit ? PAINT_TOOLS[Number(digit) - 1] : undefined
  if (next) {
    tool.value = next.id
  } else if (key === '+' || key === '=') {
    zoom.value = stepZoom(zoom.value, 1)
  } else if (key === '-' || key === '_') {
    zoom.value = stepZoom(zoom.value, -1)
  } else if (key === '[' || key === ']') {
    const index = SWATCH_ORDER.indexOf(colour.value) + (key === ']' ? 1 : -1)
    colour.value = SWATCH_ORDER[(index + SWATCH_ORDER.length) % SWATCH_ORDER.length]
  } else {
    return
  }
  event.preventDefault()
}
addEventListener('keydown', onKey)
onBeforeUnmount(() => removeEventListener('keydown', onKey))

// Status line, as in the chat: brief reconnects stay quiet once the wall has been joined.
const phase = computed(() => (status.value === 'open' ? paintState.value.kind : status.value))
const joined = ref(false)
watch(status, (next) => next === 'open' && (joined.value = true))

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
  switch (shownPhase.value) {
    case 'connecting':
      return 'Connecting…'
    case 'offline':
      return "Can't reach the wall right now. Trying again…"
    case 'reload':
      return 'The wall has been updated. Refresh the page to join in.'
    case 'crowded':
      return "Every spot at the wall is taken right now. You'll join as soon as one frees up."
    case 'ipCrowded':
      return "Too many paint tabs are open on your network. You'll join once one closes."
    case 'readonly':
      return 'The wall is read-only for now. You can still look around.'
  }
  return ''
})

const reload = () => location.reload()

// Lets two local windows compare walls from the console.
if (import.meta.env.DEV) {
  const hash = () => {
    let h = 0x811c9dc5
    for (const slot of replica.displayed) h = Math.imul(h ^ slot, 0x01000193)
    return (h >>> 0).toString(16)
  }
  Object.assign(window, { innWallHash: hash })
  onBeforeUnmount(() => Reflect.deleteProperty(window, 'innWallHash'))
}
</script>

<style scoped>
.bar {
  padding: max(0.25rem, env(safe-area-inset-top)) max(0.25rem, env(safe-area-inset-right)) 0.25rem
    max(0.25rem, env(safe-area-inset-left));
}
/* The full line only where the bar has room for it. */
@media (max-width: 639px), (min-width: 900px) and (max-width: 1119px) {
  .here-long {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
@media (min-width: 640px) and (max-width: 899px), (min-width: 1120px) {
  .here-short {
    display: none;
  }
}
</style>
