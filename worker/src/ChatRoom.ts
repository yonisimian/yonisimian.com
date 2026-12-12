import { DurableObject } from 'cloudflare:workers'
import {
  chatState,
  checkMessage,
  DEFAULT_CHAT_LIMITS,
  recordMessage,
  ROW_OVERHEAD_BYTES,
  type ChatAlert,
  type ChatCounters,
  type ChatLimits
} from '../../src/inn/core/chat'
import {
  CloseCode,
  parseChatClientMessage,
  type ChatMessage,
  type ChatRejectReason,
  type ChatServerMessage,
  type RoomState
} from '../../src/inn/core/protocol'
import {
  BucketMap,
  ipKey,
  MAX_SOCKETS_PER_IP,
  MAX_SOCKETS_PER_ROOM,
  TokenBucket,
  type DailyCount
} from '../../src/inn/core/rateLimit'
import { closeAtOnce } from './http'

type HistoryPage = { messages: ChatMessage[]; more: boolean }

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

/** A room only hibernates after this long without events. */
const HIBERNATES_AFTER_MS = 10_000

const ALERT_SUBJECTS: Record<ChatAlert, string> = {
  'lifetime-80': 'The Inn: the chat is 80% full',
  'lifetime-100': 'The Inn: the chat is full',
  'daily-quota': "The Inn: the chat used up today's quota"
}

export class ChatRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private readonly limits: ChatLimits
  private counters: ChatCounters
  /** The latest texts, newest last, for the repeat check, kept so sends read no rows. */
  private recent: string[] | null = null
  private readonly sendBuckets: BucketMap
  private readonly olderBucket: TokenBucket
  private readonly frameBuckets: BucketMap

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, sent_at INTEGER NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value);
    `)
    this.limits = {
      ...DEFAULT_CHAT_LIMITS,
      dailyQuota: positiveInt(env.CHAT_DAILY_QUOTA, DEFAULT_CHAT_LIMITS.dailyQuota),
      lifetimeBytes: positiveInt(env.CHAT_LIFETIME_BYTES, DEFAULT_CHAT_LIMITS.lifetimeBytes)
    }
    this.counters = this.loadCounters()
    this.sendBuckets = new BucketMap(this.limits.send)
    // Starts with only what the idle time before a wake would have refilled, so
    // waking never lets pages through faster than the steady rate.
    const { older } = this.limits
    const earned = Math.min(older.capacity, Math.floor(HIBERNATES_AFTER_MS / older.refillMs))
    this.olderBucket = new TokenBucket(older, Date.now(), earned)
    this.frameBuckets = new BucketMap(this.limits.frames)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request: Request): Promise<Response> {
    const ip = ipKey(request.headers.get('CF-Connecting-IP') ?? '')
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_ROOM) {
      return closeAtOnce(CloseCode.crowded, 'crowded')
    }
    if (this.ctx.getWebSockets(ip).length >= MAX_SOCKETS_PER_IP) {
      return closeAtOnce(CloseCode.ipCrowded, 'ip crowded')
    }
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, [ip])
    const now = Date.now()
    this.sendTo(server, { type: 'state', state: this.state(now), now })
    this.sendTo(server, { type: 'history', ...this.page(Number.MAX_SAFE_INTEGER) })
    this.broadcastHere()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const now = Date.now()
    const ip = this.ctx.getTags(ws)[0]
    if (!this.frameBuckets.take(ip, 1, now)) return ws.close(CloseCode.invalid, 'frames')
    const message = parseChatClientMessage(data)
    if (!message) return ws.close(CloseCode.invalid, 'invalid')
    if (message.type === 'send') return this.receive(ws, ip, message.text, now)
    if (!this.olderBucket.take(1, now)) return this.reject(ws, 'older', 'rate')
    this.sendTo(ws, { type: 'history', ...this.page(message.before) })
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.broadcastHere(ws)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcastHere(ws)
  }

  status() {
    const { count } = this.sql
      .exec<{ count: number }>('SELECT COUNT(*) AS count FROM messages')
      .one()
    return {
      state: this.state(Date.now()),
      counters: this.counters,
      limits: this.limits,
      messages: count,
      sockets: this.ctx.getWebSockets().length
    }
  }

  exportMessages(after: number, limit: number): HistoryPage {
    const rows = this.sql
      .exec<ChatMessage>(
        'SELECT id, sent_at AS sentAt, text FROM messages WHERE id > ? ORDER BY id LIMIT ?',
        after,
        limit + 1
      )
      .toArray()
    return { messages: rows.slice(0, limit), more: rows.length > limit }
  }

  deleteById(id: number) {
    return this.deleteWhere('id = ?', id)
  }

  /** Deletes the messages sent between `from` and `to` (ms since the epoch, inclusive). */
  deleteBetween(from: number, to: number) {
    return this.deleteWhere('sent_at BETWEEN ? AND ?', from, to)
  }

  setReadonly(readonly: boolean): RoomState {
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('readonly', ?)",
      readonly ? 1 : 0
    )
    this.counters = { ...this.counters, readonly }
    const now = Date.now()
    const state = this.state(now)
    this.broadcast({ type: 'state', state, now })
    return state
  }

  private receive(ws: WebSocket, ip: string, raw: string, now: number): void {
    const recent = this.recentTexts()
    const check = checkMessage(raw, recent, this.limits)
    if (!check.ok) return this.reject(ws, 'send', check.reason)
    const before = this.state(now)
    if (before.kind !== 'open') {
      // The sender thought it open, e.g. a fast clock ended its rest early.
      this.sendTo(ws, { type: 'state', state: before, now })
      return this.reject(ws, 'send', before.kind)
    }
    if (!this.sendBuckets.take(ip, 1, now)) return this.reject(ws, 'send', 'rate')

    const { counters, alerts } = recordMessage(this.counters, check.cost, now, this.limits)
    const id = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec<{ id: number }>(
          'INSERT INTO messages (sent_at, text) VALUES (?, ?) RETURNING id',
          now,
          check.text
        )
        .one()
      this.saveCounters(counters)
      return row.id
    })
    this.counters = counters
    recent.push(check.text)
    if (recent.length > this.limits.repeatWindow) recent.shift()

    const message = { type: 'message', id, sentAt: now, text: check.text } as const
    this.broadcast(message, ws, { ...message, mine: true })
    const after = this.state(now)
    if (after.kind !== before.kind) this.broadcast({ type: 'state', state: after, now })
    for (const alert of alerts) this.ctx.waitUntil(this.sendAlert(alert))
  }

  private deleteWhere(where: string, ...bindings: number[]) {
    const { deleted, bytes, counters } = this.ctx.storage.transactionSync(() => {
      const freed = this.sql
        .exec<{ deleted: number; bytes: number }>(
          `SELECT COUNT(*) AS deleted, COALESCE(SUM(length(CAST(text AS BLOB))), 0) AS bytes
           FROM messages WHERE ${where}`,
          ...bindings
        )
        .one()
      if (freed.deleted === 0) return { ...freed, counters: this.counters }
      this.sql.exec(`DELETE FROM messages WHERE ${where}`, ...bindings)
      const totalBytes = this.counters.totalBytes - freed.bytes - freed.deleted * ROW_OVERHEAD_BYTES
      const counters = { ...this.counters, totalBytes: Math.max(0, totalBytes) }
      this.saveCounters(counters)
      return { ...freed, counters }
    })
    this.counters = counters
    if (deleted > 0) {
      this.recent = null
      // Clients only learn about deletions by reloading the latest messages.
      for (const ws of this.ctx.getWebSockets()) ws.close(CloseCode.restart, 'restart')
    }
    return { deleted, bytes, totalBytes: counters.totalBytes }
  }

  private loadCounters(): ChatCounters {
    const meta = new Map(
      this.sql
        .exec<{ key: string; value: string | number }>('SELECT key, value FROM meta')
        .toArray()
        .map((row) => [row.key, row.value])
    )
    const saved = meta.get('counters')
    const parsed: { totalBytes: number; today: DailyCount } =
      typeof saved === 'string' ? JSON.parse(saved) : { totalBytes: 0, today: { day: 0, count: 0 } }
    return { ...parsed, readonly: meta.get('readonly') === 1 }
  }

  /** One row for both counters, so each message costs two rows written. */
  private saveCounters({ totalBytes, today }: ChatCounters): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('counters', ?)",
      JSON.stringify({ totalBytes, today })
    )
  }

  private recentTexts(): string[] {
    this.recent ??= this.sql
      .exec<{ text: string }>(
        'SELECT text FROM messages ORDER BY id DESC LIMIT ?',
        this.limits.repeatWindow
      )
      .toArray()
      .map((row) => row.text)
      .reverse()
    return this.recent
  }

  private state(now: number): RoomState {
    return chatState(this.counters, now, this.limits)
  }

  private page(before: number): HistoryPage {
    const size = this.limits.historyPage
    const rows = this.sql
      .exec<ChatMessage>(
        'SELECT id, sent_at AS sentAt, text FROM messages WHERE id < ? ORDER BY id DESC LIMIT ?',
        before,
        size + 1
      )
      .toArray()
    return { messages: rows.slice(0, size).reverse(), more: rows.length > size }
  }

  private reject(ws: WebSocket, to: 'send' | 'older', reason: ChatRejectReason): void {
    this.sendTo(ws, { type: 'rejected', to, reason })
  }

  private sendTo(ws: WebSocket, message: ChatServerMessage): void {
    try {
      ws.send(JSON.stringify(message))
    } catch {
      // Already closing; its close event updates the count.
    }
  }

  private broadcast(message: ChatServerMessage, sender?: WebSocket, own?: ChatServerMessage): void {
    const frame = JSON.stringify(message)
    const ownFrame = own && JSON.stringify(own)
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(ws === sender && ownFrame ? ownFrame : frame)
      } catch {
        // Already closing; its close event updates the count.
      }
    }
  }

  private broadcastHere(closing?: WebSocket): void {
    const count = this.ctx.getWebSockets().filter((ws) => ws !== closing).length
    this.broadcast({ type: 'here', count })
  }

  private async sendAlert(alert: ChatAlert): Promise<void> {
    const { totalBytes, today } = this.counters
    const { lifetimeBytes, dailyQuota } = this.limits
    console.log(`alert: ${alert}`)
    try {
      await this.env.ALERTS.send({
        from: { email: this.env.ALERT_FROM, name: 'The Inn' },
        to: this.env.ALERT_TO,
        subject: ALERT_SUBJECTS[alert],
        text: [
          `Stored: ${totalBytes.toLocaleString('en')} of ${lifetimeBytes.toLocaleString('en')} bytes.`,
          `Sent today (UTC): ${today.count.toLocaleString('en')} of ${dailyQuota.toLocaleString('en')}.`,
          alert === 'daily-quota' ? 'This may mean a spam wave.' : ''
        ].join('\n')
      })
    } catch (error) {
      console.error(`alert email failed: ${alert}`, error)
    }
  }
}
