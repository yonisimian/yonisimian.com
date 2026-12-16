import { WALL_SIZE } from '../../src/inn/core/paint'
import { CloseCode, PROTOCOL_VERSION, RELOAD_REASON } from '../../src/inn/core/protocol'
import type { ChatRoom } from './ChatRoom'
import { closeAtOnce, json, text } from './http'
import type { PaintWall } from './PaintWall'

export { ChatRoom } from './ChatRoom'
export { PaintWall } from './PaintWall'

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const SITEVERIFY_TIMEOUT_MS = 10_000
// siteverify passes any token with this secret, so skipping the call changes nothing but needing the network.
const ALWAYS_PASS_SECRET = '1x0000000000000000000000000000000AA'
// The values from .dev.vars.example. Deployed, they would let anyone in, so the Worker refuses to serve.
const EXAMPLE_SECRETS = new Set([ALWAYS_PASS_SECRET, 'local-admin-token-at-least-32-characters'])
const MAX_TURNSTILE_TOKEN = 2048
const MIN_ADMIN_TOKEN = 32

const chatRoom = (env: Env) => env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName('main'))
const paintWall = (env: Env) => env.PAINT_WALL.get(env.PAINT_WALL.idFromName('main'))

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (
      !local &&
      (EXAMPLE_SECRETS.has(env.TURNSTILE_SECRET) || EXAMPLE_SECRETS.has(env.ADMIN_TOKEN))
    ) {
      console.error('refusing to serve: an example secret is configured')
      return text(503, 'Misconfigured')
    }
    if (url.pathname === '/chat') return connect(request, url, env, chatRoom(env))
    if (url.pathname === '/paint') return connect(request, url, env, paintWall(env))
    if (url.pathname.startsWith('/admin/')) return admin(request, url, env)
    return text(404, 'Not found')
  }
} satisfies ExportedHandler<Env>

async function connect(
  request: Request,
  url: URL,
  env: Env,
  room: DurableObjectStub<ChatRoom> | DurableObjectStub<PaintWall>
): Promise<Response> {
  if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return text(426, 'Expected a WebSocket upgrade')
  }
  const allowed = env.ALLOWED_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  const origin = request.headers.get('Origin') ?? ''
  if (!allowed.includes(origin)) return text(403, 'Forbidden')
  if (url.searchParams.get('v') !== String(PROTOCOL_VERSION)) {
    return closeAtOnce(CloseCode.reload, RELOAD_REASON)
  }
  const ip = request.headers.get('CF-Connecting-IP')
  if (!ip || !(await verifyTurnstile(url.searchParams.get('t'), ip, origin, env))) {
    return text(403, 'Forbidden')
  }
  return room.fetch(request)
}

async function verifyTurnstile(
  token: string | null,
  ip: string,
  origin: string,
  env: Env
): Promise<boolean> {
  if (!token || token.length > MAX_TURNSTILE_TOKEN) return false
  if (env.TURNSTILE_SECRET === ALWAYS_PASS_SECRET) return true
  const body = new FormData()
  body.append('secret', env.TURNSTILE_SECRET)
  body.append('response', token)
  body.append('remoteip', ip)
  try {
    const response = await fetch(SITEVERIFY, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS)
    })
    const result = await response.json<{ success?: unknown; hostname?: unknown }>()
    // The token must come from the page that opened the socket.
    return result.success === true && result.hostname === new URL(origin).hostname
  } catch (error) {
    console.error('turnstile verification failed', error)
    return false
  }
}

const sha256 = async (value: string) =>
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))

/** Hashing first gives equal lengths, so the comparison takes constant time. */
async function isAdmin(request: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < MIN_ADMIN_TOKEN) return false
  const [given, expected] = await Promise.all([
    sha256(request.headers.get('Authorization') ?? ''),
    sha256(`Bearer ${env.ADMIN_TOKEN}`)
  ])
  return crypto.subtle.timingSafeEqual(given, expected)
}

function intParam(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name)
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

async function admin(request: Request, url: URL, env: Env): Promise<Response> {
  if (!(await isAdmin(request, env))) return text(401, 'Unauthorized')
  if (url.pathname.startsWith('/admin/paint/')) return paintAdmin(request, url, env)
  const room = chatRoom(env)
  switch (`${request.method} ${url.pathname}`) {
    case 'GET /admin/chat/status':
      return json(await room.status())
    case 'GET /admin/chat/messages': {
      const limit = Math.max(1, Math.min(intParam(url, 'limit') ?? 1000, 1000))
      return json(await room.exportMessages(intParam(url, 'after') ?? 0, limit))
    }
    case 'DELETE /admin/chat/messages': {
      const id = intParam(url, 'id')
      if (id !== null) return json(await room.deleteById(id))
      const from = intParam(url, 'from')
      const to = intParam(url, 'to')
      if (from === null || to === null || from > to) {
        return text(400, 'Pass ?id=<id> or ?from=<ms>&to=<ms>')
      }
      return json(await room.deleteBetween(from, to))
    }
    case 'PUT /admin/chat/readonly': {
      const on = url.searchParams.get('on')
      if (on !== '1' && on !== '0') return text(400, 'Pass ?on=1 or ?on=0')
      return json(await room.setReadonly(on === '1'))
    }
  }
  return text(404, 'Not found')
}

const NO_COPY = 'No copy for that day (see GET /admin/paint/status)'

async function paintAdmin(request: Request, url: URL, env: Env): Promise<Response> {
  const wall = paintWall(env)
  switch (`${request.method} ${url.pathname}`) {
    case 'GET /admin/paint/status':
      return json(await wall.status())
    case 'GET /admin/paint/wall': {
      const day = url.searchParams.has('day') ? intParam(url, 'day') : undefined
      if (day === null) return text(400, 'Pass ?day=<UTC day number>, or nothing for the live wall')
      const data = await wall.exportWall(day)
      if (!data) return text(404, NO_COPY)
      return new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } })
    }
    case 'POST /admin/paint/wipe': {
      const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((name) => intParam(url, name))
      if (x === null || y === null || !w || !h || x >= WALL_SIZE || y >= WALL_SIZE) {
        return text(400, `Pass ?x=&y=&w=&h= in pixels, with x and y below ${WALL_SIZE}`)
      }
      return json(await wall.wipe({ x, y, w, h }))
    }
    case 'POST /admin/paint/restore': {
      const day = intParam(url, 'day')
      if (day === null) return text(400, 'Pass ?day=<UTC day number>')
      return (await wall.restore(day)) ? json(await wall.status()) : text(404, NO_COPY)
    }
    case 'PUT /admin/paint/readonly': {
      const on = url.searchParams.get('on')
      if (on !== '1' && on !== '0') return text(400, 'Pass ?on=1 or ?on=0')
      return json(await wall.setReadonly(on === '1'))
    }
  }
  return text(404, 'Not found')
}
