// End-to-end checks against a fresh local Worker:
//   pnpm dev --persist-to "$(mktemp -d)"
//   node scripts/verify-paint.mjs
// Expects .dev.vars from .dev.vars.example. Locally, CF-Connecting-IP can be faked, so each client picks its IP.

const BASE = process.env.INN_URL ?? 'http://localhost:8787'
// It wipes and restores the wall, so it must never reach a deployed Worker.
if (!['localhost', '127.0.0.1'].includes(new URL(BASE).hostname)) {
  console.error(`refusing to run against ${BASE}: only a local Worker is allowed`)
  process.exit(1)
}
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? 'local-admin-token-at-least-32-characters'
const ORIGIN = 'http://localhost:4000'
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'
const SIZE = 512
const DAY_MS = 86_400_000

let failures = 0
function check(name, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
}

/** `[slot, run - 1]` byte pairs, as the Worker encodes the wall. */
function decodeWall(bytes) {
  const wall = new Uint8Array(SIZE * SIZE)
  let n = 0
  for (let i = 0; i < bytes.length; i += 2) {
    wall.fill(bytes[i], n, n + bytes[i + 1] + 1)
    n += bytes[i + 1] + 1
  }
  return n === wall.length ? wall : null
}

const sameWall = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i])
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Bresenham along the polyline, as the Worker paints a stroke. */
function paint(wall, { c, p }) {
  let [x, y] = p
  wall[y * SIZE + x] = c
  for (let i = 2; i < p.length; i += 2) {
    const [tx, ty] = [p[i], p[i + 1]]
    const dx = Math.abs(tx - x)
    const dy = -Math.abs(ty - y)
    const sx = x < tx ? 1 : -1
    const sy = y < ty ? 1 : -1
    let err = dx + dy
    while (x !== tx || y !== ty) {
      const e2 = 2 * err
      if (e2 >= dy) {
        err += dy
        x += sx
      }
      if (e2 <= dx) {
        err += dx
        y += sy
      }
      wall[y * SIZE + x] = c
    }
  }
}

class Client {
  constructor(ip, { origin = ORIGIN, version = 1, token = DUMMY_TOKEN } = {}) {
    this.frames = []
    this.cursor = 0
    const url = `${BASE.replace(/^http/, 'ws')}/paint?v=${version}&t=${token}`
    this.ws = new WebSocket(url, { headers: { Origin: origin, 'CF-Connecting-IP': ip } })
    this.ws.binaryType = 'arraybuffer'
    this.opened = new Promise((resolve) => this.ws.addEventListener('open', () => resolve(true)))
    this.closed = new Promise((resolve) =>
      this.ws.addEventListener('close', ({ code, reason }) => resolve({ code, reason }))
    )
    // Node fires only `error` when the upgrade is refused.
    this.refused = new Promise((resolve) => this.ws.addEventListener('error', () => resolve(true)))
    this.ws.addEventListener('message', ({ data }) =>
      this.frames.push(
        typeof data === 'string'
          ? JSON.parse(data)
          : { type: 'wall', wall: decodeWall(new Uint8Array(data)) }
      )
    )
  }

  /** The next frame (after the previous match) that satisfies `match`. */
  take(match, ms = 3000) {
    return new Promise((resolve, reject) => {
      const started = Date.now()
      const poll = () => {
        const index = this.frames.findIndex((frame, i) => i >= this.cursor && match(frame))
        if (index >= 0) {
          this.cursor = index + 1
          return resolve(this.frames[index])
        }
        if (Date.now() - started > ms) return reject(new Error(`timed out after ${ms} ms`))
        setTimeout(poll, 10)
      }
      poll()
    })
  }

  async ready() {
    const state = await this.take((f) => f.type === 'state')
    const { wall } = await this.take((f) => f.type === 'wall')
    return { state: state.state, wall }
  }

  stroke(c, p) {
    this.ws.send(JSON.stringify({ type: 'stroke', c, p }))
  }

  /** The answer to this client's next stroke: `sent` or the rejection reason. */
  async answer() {
    const frame = await this.take((f) => (f.type === 'stroke' && f.mine) || f.type === 'rejected')
    return frame.type === 'rejected' ? frame.reason : 'sent'
  }

  /** The wall as this client would have it: the connect frame plus every stroke since, in order. */
  replica() {
    const wall = this.frames.find((f) => f.type === 'wall').wall.slice()
    for (const f of this.frames) if (f.type === 'stroke') paint(wall, f)
    return wall
  }

  async strokesReceived(count, ms = 3000) {
    const started = Date.now()
    while (this.frames.filter((f) => f.type === 'stroke').length < count) {
      if (Date.now() - started > ms) throw new Error(`timed out after ${ms} ms`)
      await sleep(10)
    }
  }

  close() {
    this.ws.close()
  }
}

async function admin(method, path) {
  const response = await fetch(`${BASE}/admin/paint/${path}`, {
    method,
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }
  })
  if (!response.ok) return { status: response.status, body: null }
  const binary = response.headers.get('Content-Type') === 'application/octet-stream'
  return {
    status: response.status,
    body: binary ? decodeWall(new Uint8Array(await response.arrayBuffer())) : await response.json()
  }
}

const neverOpens = async (client) =>
  (await Promise.race([client.opened.then(() => 'open'), client.refused.then(() => 'refused')])) ===
  'refused'

// Upgrade gate
check(
  'foreign Origin is refused',
  await neverOpens(new Client('10.0.0.9', { origin: 'https://evil.example' }))
)
check(
  'a missing Turnstile token is refused',
  await neverOpens(new Client('10.0.0.9', { token: '' }))
)
{
  const { code } = await new Client('10.0.0.9', { version: 999 }).closed
  check('a version mismatch closes with 4000', code === 4000, `got ${code}`)
}

// Live strokes
const a = new Client('10.0.0.1')
const b = new Client('10.0.0.2')
{
  const [readyA, readyB] = await Promise.all([a.ready(), b.ready()])
  check(
    'connect sends the state, then the wall',
    readyA.state.kind === 'open' && readyA.wall?.length === SIZE * SIZE
  )
  check('both get the same wall', sameWall(readyA.wall, readyB.wall))
  check(
    'here counts both sockets',
    (await b.take((f) => f.type === 'here' && f.count === 2)).count === 2
  )
  a.stroke(9, [10, 10, 20, 10])
  check('the sender gets mine: true', (await a.answer()) === 'sent')
  const theirs = await b.take((f) => f.type === 'stroke')
  check(
    'others get it without mine',
    theirs.c === 9 && theirs.p.join() === '10,10,20,10' && !('mine' in theirs)
  )

  // Interleaved strokes on the same pixels: both replicas must agree with the server.
  for (let i = 0; i < 20; i++) {
    a.stroke(1 + (i % 5), [100 + (i % 3), 100])
    b.stroke(6 + (i % 5), [100 + (i % 3), 100])
  }
  const answers = []
  for (let i = 0; i < 20; i++) answers.push(await a.answer(), await b.answer())
  check(
    'interleaved strokes are all accepted',
    answers.every((answer) => answer === 'sent')
  )
  // The first stroke plus 20 from each.
  await Promise.all([a.strokesReceived(41), b.strokesReceived(41)])
  const live = (await admin('GET', 'wall')).body
  check(
    'replicas converge on the server wall',
    sameWall(a.replica(), live) && sameWall(b.replica(), live)
  )
}

// Abuse closes the socket or spends ink
{
  const c = new Client('10.0.0.3')
  await c.ready()
  c.ws.send(new Uint8Array([1, 2, 3]))
  const closed = await c.closed
  check('a binary frame closes with 1008', closed.code === 1008, JSON.stringify(closed))
  const d = new Client('10.0.0.4')
  await d.ready()
  d.stroke(99, [0, 0])
  check('an invalid stroke closes with 1008', (await d.closed).code === 1008)

  const e = new Client('10.0.0.5')
  await e.ready()
  // 1 + 3 * 511 + 466 = 2000 pixels: the whole ink bucket.
  const full = [0, 300, 511, 300, 0, 300, 511, 300, 45, 300]
  e.stroke(3, full)
  e.stroke(3, full)
  const answers = [await e.answer(), await e.answer()]
  check('a full bucket of ink, then none', answers.join() === 'sent,ink', answers.join())
  e.close()

  const f = new Client('10.0.0.6')
  await f.ready()
  for (let i = 0; i < 50; i++) f.stroke(2, [i, 400])
  const flooded = await f.closed
  check(
    'the frame budget closes with 1008',
    flooded.code === 1008 && flooded.reason === 'frames',
    JSON.stringify(flooded)
  )

  const crowd = Array.from({ length: 9 }, () => new Client('10.0.0.7'))
  const results = await Promise.all(
    crowd.map((client) =>
      Promise.race([client.ready().then(() => 0), client.closed.then((c) => c.code)])
    )
  )
  check(
    'the 9th socket from one IP closes with 4002',
    results.filter((r) => r === 4002).length === 1,
    results.join()
  )
  crowd.forEach((client) => client.close())
}

// Flushes and daily copies
const today = Math.floor(Date.now() / DAY_MS)
{
  await sleep(2500)
  const status = (await admin('GET', 'status')).body
  check('the wall is flushed after drawing stops', status.dirty === false, JSON.stringify(status))
  check(
    "the first flush keeps today's copy",
    status.copies.some((copy) => copy.day === today),
    JSON.stringify(status.copies)
  )
  const late = new Client('10.0.1.1')
  const { wall } = await late.ready()
  check('a new client gets the live wall', sameWall(wall, (await admin('GET', 'wall')).body))
  late.close()
}

// Read-only
{
  await admin('PUT', 'readonly?on=1')
  check(
    'read-only is broadcast',
    (await a.take((f) => f.type === 'state')).state.kind === 'readonly'
  )
  a.stroke(4, [5, 5])
  check('read-only rejects strokes', (await a.answer()) === 'readonly')
  const late = new Client('10.0.1.2')
  check('read-only is sent on connect', (await late.ready()).state.kind === 'readonly')
  late.close()
  await admin('PUT', 'readonly?on=0')
  check('read-only can be lifted', (await a.take((f) => f.type === 'state')).state.kind === 'open')
}

// Admin
{
  const anonymous = await fetch(`${BASE}/admin/paint/status`)
  check('admin needs the token', anonymous.status === 401)
  check('a missing copy is a 404', (await admin('GET', 'wall?day=1')).status === 404)
  check('restoring a missing copy is a 404', (await admin('POST', 'restore?day=1')).status === 404)
  check('a bad wipe is a 400', (await admin('POST', 'wipe?x=0&y=0&w=0&h=5')).status === 400)

  const wiped = await admin('POST', 'wipe?x=5&y=5&w=100&h=100')
  check('wiping counts the pixels', wiped.body?.wiped === 10_000, JSON.stringify(wiped.body))
  check('wiping closes sockets with 1012', (await a.closed).code === 1012)
  const after = new Client('10.0.1.3')
  const { wall } = await after.ready()
  let blank = true
  for (let y = 5; y < 105; y++) for (let x = 5; x < 105; x++) blank &&= wall[y * SIZE + x] === 0
  check('the wiped rectangle is paper', blank && wall[300 * SIZE] === 3)

  const copy = (await admin('GET', `wall?day=${today}`)).body
  const restored = await admin('POST', `restore?day=${today}`)
  check(
    'restoring answers with the status',
    restored.status === 200 && restored.body.dirty === false
  )
  check('restoring closes sockets with 1012', (await after.closed).code === 1012)
  const back = new Client('10.0.1.4')
  check("the wall is today's copy again", sameWall((await back.ready()).wall, copy))
  back.close()
}

b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
