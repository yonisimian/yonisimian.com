<template>
  <div
    ref="viewport"
    class="fixed inset-0 overflow-hidden select-none bg-[#808080] touch-none"
    :style="{ cursor }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp($event, false)"
    @pointercancel="onPointerUp($event, true)"
    @wheel.prevent="onWheel"
    @contextmenu.prevent
  >
    <canvas
      ref="canvas"
      :width="WALL_SIZE"
      :height="WALL_SIZE"
      class="wall absolute left-0 top-0"
      :style="canvasStyle"
      role="img"
      aria-label="The shared paint wall"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { WALL_SIZE, type Bounds } from '/@/inn/core/paint'
import { nearestZoom, stepZoom, ZOOM_STEPS, type PaintTool } from '/@/functions/inn'

const props = defineProps<{
  /** Palette slots, row-major. The same array throughout; `invalidate` reports changes. */
  wall: Uint8Array
  /** Each slot's colour as the canvas stores a pixel (RGBA bytes, little-endian). */
  colours: Uint32Array
  tool: PaintTool
  canDraw: boolean
  drying: boolean
}>()

const emit = defineEmits<{
  drawStart: [x: number, y: number]
  drawMove: [x: number, y: number]
  drawEnd: []
  pick: [slot: number]
}>()

const zoom = defineModel<number>('zoom', { required: true })

// A first finger waits this long before drawing, in case a second one turns it into a pinch.
const TOUCH_DRAW_DELAY_MS = 80
const HASH_DELAY_MS = 300

const viewport = useTemplateRef('viewport')
const canvas = useTemplateRef('canvas')

const screen = ref({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 })
const onResize = () =>
  (screen.value = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 })

const clampToWall = (value: number) => Math.max(0, Math.min(WALL_SIZE, value))

/** `#x,y,zoom`: the wall pixel at the centre of the screen. */
function readHash(): { x: number; y: number } {
  const [x, y, z] = location.hash.slice(1).split(',').map(Number)
  if ((ZOOM_STEPS as readonly number[]).includes(z)) zoom.value = z
  return Number.isFinite(x) && Number.isFinite(y)
    ? { x: clampToWall(x), y: clampToWall(y) }
    : { x: WALL_SIZE / 2, y: WALL_SIZE / 2 }
}
const centre = ref(readHash())

/** Device pixels per wall pixel: whole, so blocks never alternate between widths. */
const scaleFor = (z: number) => Math.max(1, Math.round(z * screen.value.dpr))
const cssPerPixel = computed(() => scaleFor(zoom.value) / screen.value.dpr)
const toDevicePixel = (css: number) => Math.round(css * screen.value.dpr) / screen.value.dpr
const origin = computed(() => ({
  x: toDevicePixel(screen.value.width / 2 - centre.value.x * cssPerPixel.value),
  y: toDevicePixel(screen.value.height / 2 - centre.value.y * cssPerPixel.value)
}))
const canvasStyle = computed(() => ({
  width: `${WALL_SIZE * cssPerPixel.value}px`,
  height: `${WALL_SIZE * cssPerPixel.value}px`,
  transform: `translate(${origin.value.x}px, ${origin.value.y}px)`
}))

/** Moves the view by a screen distance in CSS px, keeping the centre on the wall. */
function panBy(dx: number, dy: number): void {
  centre.value = {
    x: clampToWall(centre.value.x - dx / cssPerPixel.value),
    y: clampToWall(centre.value.y - dy / cssPerPixel.value)
  }
}

/** Zooms with the wall point under (`fx`, `fy`) staying put. */
function zoomAt(next: number, fx: number, fy: number): void {
  if (next === zoom.value) return
  const after = scaleFor(next) / screen.value.dpr
  const ratio = cssPerPixel.value / after - 1
  panBy((fx - screen.value.width / 2) * ratio, (fy - screen.value.height / 2) * ratio)
  zoom.value = next
}

let hashTimer: ReturnType<typeof setTimeout> | undefined
watch([centre, zoom], () => {
  clearTimeout(hashTimer)
  hashTimer = setTimeout(() => {
    const { x, y } = centre.value
    // Keeps the router's state, which it needs for back and forward.
    history.replaceState(history.state, '', `#${Math.round(x)},${Math.round(y)},${zoom.value}`)
  }, HASH_DELAY_MS)
})

// Input
type Point = { x: number; y: number }
type Draw = { kind: 'draw'; id: number; started: boolean; queued: Point[] }
type Gesture =
  | Draw
  | { kind: 'pan'; id: number; last: Point }
  | { kind: 'pinch'; distance: number; zoom: number; mid: Point }

let gesture: Gesture | null = null
const panning = ref(false)
const spaceHeld = ref(false)
const touches = new Map<number, Point>()
let touchTimer: ReturnType<typeof setTimeout> | undefined

const toWall = (event: PointerEvent): Point => ({
  x: Math.floor((event.clientX - origin.value.x) / cssPerPixel.value),
  y: Math.floor((event.clientY - origin.value.y) / cssPerPixel.value)
})

const isOnWall = ({ x, y }: Point) => x >= 0 && y >= 0 && x < WALL_SIZE && y < WALL_SIZE

function startDrawing(draw: Draw): void {
  draw.started = true
  const [first, ...rest] = draw.queued
  emit('drawStart', first.x, first.y)
  for (const point of rest) emit('drawMove', point.x, point.y)
}

function onPointerDown(event: PointerEvent): void {
  viewport.value?.setPointerCapture(event.pointerId)
  const screenPoint = { x: event.clientX, y: event.clientY }
  if (event.pointerType === 'touch') {
    touches.set(event.pointerId, screenPoint)
    if (touches.size === 2) return startPinch()
  }
  if (gesture) return
  if (event.button === 1 || (event.button === 0 && (spaceHeld.value || props.tool === 'hand'))) {
    gesture = { kind: 'pan', id: event.pointerId, last: screenPoint }
    panning.value = true
    return
  }
  if (event.button !== 0) return
  const point = toWall(event)
  if (props.tool === 'picker' || event.altKey) {
    if (isOnWall(point)) emit('pick', props.wall[point.y * WALL_SIZE + point.x])
    return
  }
  const draw: Draw = { kind: 'draw', id: event.pointerId, started: false, queued: [point] }
  gesture = draw
  if (event.pointerType !== 'touch') return startDrawing(draw)
  touchTimer = setTimeout(() => gesture === draw && startDrawing(draw), TOUCH_DRAW_DELAY_MS)
}

function startPinch(): void {
  clearTimeout(touchTimer)
  if (gesture?.kind === 'draw' && gesture.started) emit('drawEnd')
  const [a, b] = [...touches.values()]
  gesture = {
    kind: 'pinch',
    distance: Math.hypot(a.x - b.x, a.y - b.y),
    zoom: zoom.value,
    mid: midpoint(a, b)
  }
  panning.value = false
}

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

function onPointerMove(event: PointerEvent): void {
  const screenPoint = { x: event.clientX, y: event.clientY }
  if (touches.has(event.pointerId)) touches.set(event.pointerId, screenPoint)
  if (gesture?.kind === 'pinch') {
    if (touches.size < 2) return
    const [a, b] = [...touches.values()]
    const mid = midpoint(a, b)
    panBy(mid.x - gesture.mid.x, mid.y - gesture.mid.y)
    gesture.mid = mid
    const distance = Math.hypot(a.x - b.x, a.y - b.y)
    zoomAt(nearestZoom((gesture.zoom * distance) / gesture.distance), mid.x, mid.y)
    return
  }
  if (gesture?.id !== event.pointerId) return
  if (gesture.kind === 'pan') {
    panBy(screenPoint.x - gesture.last.x, screenPoint.y - gesture.last.y)
    gesture.last = screenPoint
  } else if (gesture.started) {
    const { x, y } = toWall(event)
    emit('drawMove', x, y)
  } else {
    gesture.queued.push(toWall(event))
  }
}

function onPointerUp(event: PointerEvent, cancelled: boolean): void {
  touches.delete(event.pointerId)
  if (gesture?.kind === 'pinch') {
    // The finger left behind doesn't start drawing.
    if (touches.size === 0) gesture = null
    return
  }
  if (gesture?.id !== event.pointerId) return
  if (gesture.kind === 'draw') {
    clearTimeout(touchTimer)
    // A quick tap is a dot; a cancelled touch never drew.
    if (!gesture.started && !cancelled) startDrawing(gesture)
    if (gesture.started) emit('drawEnd')
  }
  gesture = null
  panning.value = false
}

let wheelTotal = 0
function onWheel(event: WheelEvent): void {
  const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
  wheelTotal += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : lines)
  // Trackpad pinches arrive as small ctrl+wheel steps.
  if (Math.abs(wheelTotal) < (event.ctrlKey ? 25 : 100)) return
  const next = stepZoom(zoom.value, wheelTotal < 0 ? 1 : -1)
  wheelTotal = 0
  zoomAt(next, event.clientX, event.clientY)
}

// Space pans only while nothing else has focus, so it still presses focused buttons.
function onKey(event: KeyboardEvent): void {
  if (event.code !== 'Space' || event.target !== document.body) return
  event.preventDefault()
  spaceHeld.value = event.type === 'keydown'
}
const releaseSpace = () => (spaceHeld.value = false)

const cursor = computed(() => {
  if (panning.value) return 'grabbing'
  if (spaceHeld.value || props.tool === 'hand') return 'grab'
  if (props.tool === 'picker') return 'crosshair'
  if (!props.canDraw) return 'not-allowed'
  return props.drying ? 'wait' : 'crosshair'
})

// Rendering: palette slots to pixels with putImageData, so no browser ever anti-aliases them.
const FULL: Bounds = { x0: 0, y0: 0, x1: WALL_SIZE - 1, y1: WALL_SIZE - 1 }
let context: CanvasRenderingContext2D | null = null
let image: ImageData | null = null
let dirty: Bounds | null = null
let frame = 0

function invalidate(bounds: Bounds = FULL): void {
  dirty = dirty
    ? {
        x0: Math.min(dirty.x0, bounds.x0),
        y0: Math.min(dirty.y0, bounds.y0),
        x1: Math.max(dirty.x1, bounds.x1),
        y1: Math.max(dirty.y1, bounds.y1)
      }
    : { ...bounds }
  frame ||= requestAnimationFrame(render)
}

function render(): void {
  frame = 0
  if (!dirty || !context || !image) return
  const { x0, y0, x1, y1 } = dirty
  dirty = null
  const { wall, colours } = props
  const pixels = new Uint32Array(image.data.buffer)
  for (let y = y0; y <= y1; y++) {
    for (let i = y * WALL_SIZE + x0, end = y * WALL_SIZE + x1; i <= end; i++) {
      pixels[i] = colours[wall[i]]
    }
  }
  context.putImageData(image, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1)
}

watch(
  () => props.colours,
  () => invalidate()
)

onMounted(() => {
  context = canvas.value?.getContext('2d') ?? null
  image = context?.createImageData(WALL_SIZE, WALL_SIZE) ?? null
  invalidate()
  addEventListener('resize', onResize)
  addEventListener('keydown', onKey)
  addEventListener('keyup', onKey)
  addEventListener('blur', releaseSpace)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  clearTimeout(hashTimer)
  clearTimeout(touchTimer)
  removeEventListener('resize', onResize)
  removeEventListener('keydown', onKey)
  removeEventListener('keyup', onKey)
  removeEventListener('blur', releaseSpace)
})

defineExpose({ invalidate })
</script>

<style scoped>
.wall {
  image-rendering: pixelated;
  transform-origin: 0 0;
}
</style>
