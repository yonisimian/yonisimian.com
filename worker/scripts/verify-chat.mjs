// End-to-end checks against a fresh local Worker with scaled-down chat limits:
//   pnpm dev --persist-to "$(mktemp -d)" --var CHAT_LIFETIME_BYTES:10000 --var CHAT_DAILY_QUOTA:30
//   node scripts/verify-chat.mjs
// Expects .dev.vars from .dev.vars.example. Locally, CF-Connecting-IP can be faked, so each client picks its IP.

const BASE = process.env.INN_URL ?? 'http://localhost:8787'
// It deletes every message, so it must never reach a deployed Worker.
if (!['localhost', '127.0.0.1'].includes(new URL(BASE).hostname)) {
  console.error(`refusing to run against ${BASE}: only a local Worker is allowed`)
  process.exit(1)
}
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? 'local-admin-token-at-least-32-characters'
const ORIGIN = 'http://localhost:4000'
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'
const LIFETIME_BYTES = 10_000
const DAILY_QUOTA = 30

let failures = 0
function check(name, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
}

class Client {
  constructor(ip, { origin = ORIGIN, version = 1, token = DUMMY_TOKEN } = {}) {
    this.frames = []
    this.cursor = 0
    const url = `${BASE.replace(/^http/, 'ws')}/chat?v=${version}&t=${token}`
    this.ws = new WebSocket(url, { headers: { Origin: origin, 'CF-Connecting-IP': ip } })
    this.opened = new Promise((resolve) => this.ws.addEventListener('open', () => resolve(true)))
    this.closed = new Promise((resolve) =>
      this.ws.addEventListener('close', ({ code, reason }) => resolve({ code, reason }))
    )
    // Node fires only `error` when the upgrade is refused.
    this.refused = new Promise((resolve) => this.ws.addEventListener('error', () => resolve(true)))
    this.ws.addEventListener('message', ({ data }) => this.frames.push(JSON.parse(data)))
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
    const history = await this.take((f) => f.type === 'history')
    return { state: state.state, history }
  }

  async send(text) {
    this.ws.send(JSON.stringify({ type: 'send', text }))
    return this.take(
      (f) => (f.type === 'message' && f.mine) || (f.type === 'rejected' && f.to === 'send')
    )
  }

  close() {
    this.ws.close()
  }
}

const outcome = (frame) => (frame.type === 'rejected' ? frame.reason : 'sent')

async function admin(method, path) {
  const response = await fetch(`${BASE}/admin/chat/${path}`, {
    method,
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }
  })
  return { status: response.status, body: response.ok ? await response.json() : null }
}

/** Sends from fresh IPs, so the per-IP bucket never interferes. */
let nextIp = 0
async function sendFresh(text) {
  const client = new Client(`10.9.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`)
  await client.ready()
  const answer = await client.send(text)
  client.close()
  return answer
}

const neverOpens = async (client) =>
  (await Promise.race([client.opened.then(() => 'open'), client.refused.then(() => 'refused')])) ===
  'refused'

// Upgrade gate
check(
  'foreign Origin is refused',
  await neverOpens(new Client('10.0.0.9', { origin: 'https://evil.example' }))
)
// Turnstile's local test secret passes any token, so only a missing one can be checked here.
check(
  'a missing Turnstile token is refused',
  await neverOpens(new Client('10.0.0.9', { token: '' }))
)
{
  const { code } = await new Client('10.0.0.9', { version: 999 }).closed
  check('a version mismatch closes with 4000', code === 4000, `got ${code}`)
}

// Live messages and validation
const a = new Client('10.0.0.1')
const b = new Client('10.0.0.2')
{
  const [readyA] = await Promise.all([a.ready(), b.ready()])
  check(
    'connect sends state and history',
    readyA.state.kind === 'open' && readyA.history.messages.length === 0
  )
  const stateFrame = a.frames.find((f) => f.type === 'state')
  check(
    "state carries the server's time",
    Math.abs(stateFrame.now - Date.now()) < 5000,
    JSON.stringify(stateFrame)
  )
  check(
    'here counts both sockets',
    (await b.take((f) => f.type === 'here' && f.count === 2)).count === 2
  )
  const mine = await a.send('  hi from a\n')
  const theirs = await b.take((f) => f.type === 'message')
  check(
    'the sender gets mine: true',
    mine.type === 'message' && mine.mine === true && mine.text === 'hi from a'
  )
  check('others get it without mine', theirs.text === 'hi from a' && !('mine' in theirs))
  check('links are rejected', outcome(await a.send('see https://x.y')) === 'link')
  check('www. is rejected', outcome(await a.send('www.example')) === 'link')
  const repeats = []
  for (let i = 0; i < 3; i++) repeats.push(outcome(await b.send('hi from a')))
  check('a text is allowed 3 times, not 4', repeats.join() === 'sent,sent,repeated', repeats.join())
  check('invisible messages are rejected', outcome(await a.send('\u200b \u3164')) === 'empty')
  check('overlong messages are rejected', outcome(await a.send('x'.repeat(501))) === 'long')
  const burst = []
  for (let i = 0; i < 5; i++) burst.push(outcome(await a.send(`burst ${i}`)))
  check(
    'the per-IP send bucket allows a burst of 5',
    burst.join() === 'sent,sent,sent,sent,rate',
    burst.join()
  )
  check('another IP is unaffected', outcome(await b.send('hi from b')) === 'sent')
  const latest = a.frames.filter((f) => f.type === 'message').at(-1)
  // The room's page budget may be spent by earlier checks, so the ask may have to wait like the client does.
  let older
  for (let tries = 0; !older && tries < 3; tries++) {
    a.ws.send(JSON.stringify({ type: 'older', before: latest.id }))
    const answer = await a.take((f) => f.type === 'history' || f.to === 'older')
    if (answer.type === 'history') older = answer
    else await new Promise((resolve) => setTimeout(resolve, 3000))
  }
  check(
    'older pages load',
    older?.messages.length === 7 && older.more === false,
    JSON.stringify(older)
  )
  const drain = []
  for (let i = 0; i < 11; i++) {
    b.ws.send(JSON.stringify({ type: 'older', before: latest.id }))
    drain.push(await b.take((f) => f.type === 'history' || f.to === 'older'))
  }
  a.ws.send(JSON.stringify({ type: 'older', before: latest.id }))
  const afterDrain = await a.take((f) => f.type === 'history' || f.to === 'older')
  check(
    'older pages share one budget across IPs',
    drain.at(-1).reason === 'rate' && afterDrain.reason === 'rate',
    JSON.stringify(afterDrain)
  )
}

// Abuse closes the socket
{
  const c = new Client('10.0.0.3')
  await c.ready()
  c.ws.send('{"type":"nope"}')
  const { code } = await c.closed
  check('an unknown frame closes with 1008', code === 1008, `got ${code}`)
  const d = new Client('10.0.0.4')
  await d.ready()
  for (let i = 0; i < 25; i++) d.ws.send(JSON.stringify({ type: 'older', before: 1 }))
  const closed = await d.closed
  check(
    'the frame budget closes with 1008',
    closed.code === 1008 && closed.reason === 'frames',
    JSON.stringify(closed)
  )
  const crowd = Array.from({ length: 9 }, () => new Client('10.0.0.5'))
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

// Lifetime cap
{
  const before = (await admin('GET', 'status')).body
  const outcomes = []
  let state = before.state
  while (state.kind === 'open' && outcomes.length < 40) {
    outcomes.push(outcome(await sendFresh(`${outcomes.length} ${'x'.repeat(440)}`)))
    state = (await admin('GET', 'status')).body.state
  }
  check(
    'big messages are sent until the cap',
    outcomes.every((o) => o === 'sent'),
    outcomes.join()
  )
  const full = await a.take((f) => f.type === 'state')
  check(
    'the chat turns full',
    full.state.kind === 'full' && state.kind === 'full',
    JSON.stringify(full)
  )
  const late = new Client('10.0.1.1')
  await late.ready()
  const refused = await late.send('one more')
  check(
    'a full chat rejects messages and resends its state to the sender',
    outcome(refused) === 'full' && late.frames.filter((f) => f.type === 'state').length === 2
  )
  late.close()
  const status = (await admin('GET', 'status')).body
  check(
    'the cap is passed by less than one message',
    status.counters.totalBytes >= LIFETIME_BYTES &&
      status.counters.totalBytes < LIFETIME_BYTES + 600
  )
}

// Admin
{
  const anonymous = await fetch(`${BASE}/admin/chat/status`)
  check('admin needs the token', anonymous.status === 401)
  const wrong = await fetch(`${BASE}/admin/chat/status`, {
    headers: { Authorization: 'Bearer nope' }
  })
  check('admin rejects a wrong token', wrong.status === 401)
  const exported = await admin('GET', 'messages?after=0&limit=5')
  check('export pages', exported.body.messages.length === 5 && exported.body.more === true)
  const clamped = await admin('GET', 'messages?limit=0')
  check('export returns at least one message', clamped.body.messages.length === 1)
  const removed = await admin('DELETE', `messages?from=0&to=${Date.now()}`)
  const { code } = await a.closed
  check('deleting closes sockets with 1012', code === 1012, `got ${code}`)
  check('deleting frees every byte', removed.body.totalBytes === 0, JSON.stringify(removed.body))
}

// Daily quota
{
  const e = new Client('10.0.0.6')
  const { state, history } = await e.ready()
  check('deleting reopens a full chat', state.kind === 'open' && history.messages.length === 0)
  const { count } = (await admin('GET', 'status')).body.counters.today
  for (let i = count; i < DAILY_QUOTA; i++) await sendFresh(`quota ${i}`)
  const resting = await e.take((f) => f.type === 'state')
  const midnight = Math.ceil(Date.now() / 86_400_000) * 86_400_000
  check(
    'the quota rests the chat until midnight UTC',
    resting.state.kind === 'resting' && resting.state.until === midnight,
    JSON.stringify(resting)
  )
  check('a resting chat rejects messages', outcome(await sendFresh('after hours')) === 'resting')

  await admin('PUT', 'readonly?on=1')
  check(
    'read-only is broadcast',
    (await e.take((f) => f.type === 'state')).state.kind === 'readonly'
  )
  check('read-only rejects messages', outcome(await sendFresh('read only')) === 'readonly')
  await admin('PUT', 'readonly?on=0')
  check(
    'leaving read-only restores the state',
    (await e.take((f) => f.type === 'state')).state.kind === 'resting'
  )
  e.close()
}

b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
console.log(
  'The Worker log should show exactly one each of: alert: lifetime-80, alert: lifetime-100, alert: daily-quota'
)
process.exit(failures ? 1 : 0)
