import { DurableObject } from 'cloudflare:workers'
import {
  decodeWall,
  encodeWall,
  FRAMES,
  INK,
  nextFlushAt,
  paintStroke,
  PAPER,
  strokeInk,
  WALL_SIZE,
  type Stroke
} from '../../src/inn/core/paint'
import {
  CloseCode,
  parsePaintClientMessage,
  type PaintRejectReason,
  type PaintServerMessage,
  type PaintState
} from '../../src/inn/core/protocol'
import {
  BucketMap,
  DAY_MS,
  ipKey,
  MAX_SOCKETS_PER_IP,
  MAX_SOCKETS_PER_ROOM
} from '../../src/inn/core/rateLimit'
import { closeAtOnce } from './http'

/** Daily copies kept for griefing recovery, at most 512 KiB each. */
const COPIES_KEPT = 7

const utcDay = (now: number): number => Math.floor(now / DAY_MS)

// SQLite binds BLOBs from ArrayBuffers.
const toBuffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export class PaintWall extends DurableObject<Env> {
  private readonly sql: SqlStorage
  /** Loaded on the first event after a wake (a stroke or a connect), kept until hibernation. */
  private wall: Uint8Array | null = null
  private isReadonly = false
  /** `encodeWall(wall)` until the next change. */
  private encoded: Uint8Array | null = null
  private dirtySince: number | null = null
  private flushTimer: number | null = null
  /** The UTC day of the latest daily copy. */
  private copyDay: number | null = null
  private readonly inkBuckets = new BucketMap(INK)
  private readonly frameBuckets = new BucketMap(FRAMES)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    // INTEGER PRIMARY KEY is the rowid, so writing a row costs one row and no index.
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS wall (id INTEGER PRIMARY KEY CHECK (id = 0), data BLOB NOT NULL, readonly INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS copies (day INTEGER PRIMARY KEY, data BLOB NOT NULL);
    `)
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
    this.sendTo(server, { type: 'state', state: this.state() })
    // Built in this event, so it holds every earlier stroke and none of the later ones.
    this.sendTo(server, this.encodedWall())
    this.broadcastHere()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const now = Date.now()
    const ip = this.ctx.getTags(ws)[0]
    if (!this.frameBuckets.take(ip, 1, now)) return ws.close(CloseCode.invalid, 'frames')
    const message = parsePaintClientMessage(data)
    if (!message) return ws.close(CloseCode.invalid, 'invalid')
    const wall = this.load()
    if (this.isReadonly) return this.reject(ws, 'readonly')
    const stroke: Stroke = { c: message.c, p: message.p }
    if (!this.inkBuckets.take(ip, strokeInk(stroke), now)) return this.reject(ws, 'ink')
    paintStroke(stroke, wall)
    this.changed(now)
    const frame = { type: 'stroke', ...stroke } as const
    this.broadcast(frame, ws, { ...frame, mine: true })
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.broadcastHere(ws)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcastHere(ws)
  }

  status() {
    const copies = this.sql
      .exec<{ day: number; bytes: number }>(
        'SELECT day, length(data) AS bytes FROM copies ORDER BY day'
      )
      .toArray()
    return {
      state: this.state(),
      sockets: this.ctx.getWebSockets().length,
      bytes: this.encodedWall().length,
      dirty: this.dirtySince !== null,
      copies: copies.map(({ day, bytes }) => ({
        day,
        date: new Date(day * DAY_MS).toISOString().slice(0, 10),
        bytes
      }))
    }
  }

  /** The live wall, or the daily copy of UTC day `day`, as `encodeWall` output. */
  exportWall(day?: number): Uint8Array | null {
    if (day === undefined) return this.encodedWall()
    const row = this.sql
      .exec<{ data: ArrayBuffer }>('SELECT data FROM copies WHERE day = ?', day)
      .toArray()[0]
    return row ? new Uint8Array(row.data) : null
  }

  /** Paints the rectangle (clipped to the wall) with paper. */
  wipe({ x, y, w, h }: Rect) {
    const wall = this.load()
    const x1 = Math.min(WALL_SIZE, x + w)
    const y1 = Math.min(WALL_SIZE, y + h)
    for (let row = y; row < y1; row++) wall.fill(PAPER, row * WALL_SIZE + x, row * WALL_SIZE + x1)
    this.replaced()
    return { wiped: Math.max(0, x1 - x) * Math.max(0, y1 - y) }
  }

  /** Puts back the daily copy of UTC day `day`; `false` if there is none. */
  restore(day: number): boolean {
    const data = this.exportWall(day)
    const copy = data && decodeWall(data)
    if (!copy) return false
    this.load().set(copy)
    this.replaced()
    return true
  }

  setReadonly(readonly: boolean): PaintState {
    this.load()
    this.sql.exec(
      `INSERT INTO wall (id, data, readonly) VALUES (0, ?, ?)
       ON CONFLICT (id) DO UPDATE SET readonly = excluded.readonly`,
      toBuffer(this.encodedWall()),
      readonly ? 1 : 0
    )
    this.isReadonly = readonly
    const state = this.state()
    this.broadcast({ type: 'state', state })
    return state
  }

  private load(): Uint8Array {
    if (this.wall) return this.wall
    const row = this.sql
      .exec<{ data: ArrayBuffer; readonly: number }>('SELECT data, readonly FROM wall')
      .toArray()[0]
    this.isReadonly = row?.readonly === 1
    const wall = row && decodeWall(new Uint8Array(row.data))
    // Daily copies survive this, so the owner can restore one.
    if (row && !wall) console.error('the stored wall is malformed; starting from a blank one')
    this.wall = wall || new Uint8Array(WALL_SIZE * WALL_SIZE)
    return this.wall
  }

  private encodedWall(): Uint8Array {
    this.encoded ??= encodeWall(this.load())
    return this.encoded
  }

  private state(): PaintState {
    this.load()
    return this.isReadonly ? { kind: 'readonly' } : { kind: 'open' }
  }

  /** A pending timer keeps the object awake, so going idle never loses pixels. */
  private changed(now: number): void {
    this.encoded = null
    this.dirtySince ??= now
    clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => this.flush(), nextFlushAt(this.dirtySince, now) - now)
  }

  /** Writes the wall as one row. The first flush of a UTC day also keeps a copy of it. */
  private flush(): void {
    clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (this.dirtySince === null) return
    const data = toBuffer(this.encodedWall())
    const day = utcDay(Date.now())
    this.copyDay ??= this.sql
      .exec<{ day: number }>('SELECT COALESCE(MAX(day), -1) AS day FROM copies')
      .one().day
    const firstToday = day > this.copyDay
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO wall (id, data) VALUES (0, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
        data
      )
      if (!firstToday) return
      this.sql.exec('INSERT OR REPLACE INTO copies (day, data) VALUES (?, ?)', day, data)
      // The latest copies, not the latest days, so a quiet week doesn't drop them all.
      this.sql.exec(
        'DELETE FROM copies WHERE day NOT IN (SELECT day FROM copies ORDER BY day DESC LIMIT ?)',
        COPIES_KEPT
      )
    })
    if (firstToday) this.copyDay = day
    this.dirtySince = null
  }

  /** Pixels changed without a stroke, so every client reconnects for the new wall. */
  private replaced(): void {
    this.changed(Date.now())
    this.flush()
    for (const ws of this.ctx.getWebSockets()) ws.close(CloseCode.restart, 'restart')
  }

  private reject(ws: WebSocket, reason: PaintRejectReason): void {
    this.sendTo(ws, { type: 'rejected', reason })
  }

  private sendTo(ws: WebSocket, message: PaintServerMessage | Uint8Array): void {
    try {
      ws.send(message instanceof Uint8Array ? message : JSON.stringify(message))
    } catch {
      // Already closing; its close event updates the count.
    }
  }

  private broadcast(
    message: PaintServerMessage,
    sender?: WebSocket,
    own?: PaintServerMessage
  ): void {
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
}
