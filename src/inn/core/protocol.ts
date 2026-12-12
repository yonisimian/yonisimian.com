import { isValidStroke, type Stroke } from './paint'

/** Sent as `?v=` on every socket URL. Bump on any wire change and deploy the Worker first. */
export const PROTOCOL_VERSION = 1
export const MAX_FRAME_BYTES = 4096

export const CloseCode = {
  /** Malformed, oversized, or unknown frame, or over the frame budget. */
  invalid: 1008,
  /** Protocol version mismatch: the client should ask the visitor to refresh. */
  reload: 4000,
  /** The server dropped every socket after a change (e.g. a deletion); reconnect at once. */
  restart: 1012,
  /** The room has no free socket. */
  crowded: 4001,
  /** Too many sockets from one IP (or IPv6 /64). */
  ipCrowded: 4002
} as const
export const RELOAD_REASON = 'reload'

export type RoomState =
  { kind: 'open' } | { kind: 'resting'; until: number } | { kind: 'full' } | { kind: 'readonly' }
export type PaintState = Extract<RoomState, { kind: 'open' | 'readonly' }>

// A type, not an interface, so it fits the Worker's SQL row constraint.
export type ChatMessage = {
  id: number
  sentAt: number
  text: string
}

type ClosedKind = Exclude<RoomState['kind'], 'open'>

export type ChatRejectReason = 'empty' | 'long' | 'link' | 'repeated' | 'rate' | ClosedKind

export type ChatClientMessage = { type: 'send'; text: string } | { type: 'older'; before: number }

export type ChatServerMessage =
  | ({ type: 'message'; mine?: true } & ChatMessage)
  | { type: 'history'; messages: ChatMessage[]; more: boolean }
  /** `now` is the server's clock, so a client can time the end of a rest without trusting its own. */
  | { type: 'state'; state: RoomState; now: number }
  | { type: 'here'; count: number }
  | { type: 'rejected'; to: 'send' | 'older'; reason: ChatRejectReason }

export type PaintRejectReason = 'ink' | 'readonly'

export type PaintClientMessage = { type: 'stroke' } & Stroke

/**
 * On connect, the wall arrives as one binary frame of `encodeWall` output.
 * The sender's own strokes come back with `mine: true`, in order with its `rejected`s.
 */
export type PaintServerMessage =
  | ({ type: 'stroke'; mine?: true } & Stroke)
  | { type: 'state'; state: PaintState }
  | { type: 'here'; count: number }
  | { type: 'rejected'; reason: PaintRejectReason }

const encoder = new TextEncoder()

export const utf8Length = (text: string): number => encoder.encode(text).length

type Frame = Record<string, unknown>

function readFrame(data: string | ArrayBuffer): Frame | null {
  // A UTF-16 code unit never takes fewer UTF-8 bytes, so the cheap length check is safe.
  if (typeof data !== 'string' || data.length > MAX_FRAME_BYTES) return null
  if (utf8Length(data) > MAX_FRAME_BYTES) return null
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Frame)
    : null
}

const hasExactly = (frame: Frame, keys: readonly string[]): boolean =>
  Object.keys(frame).length === keys.length && keys.every((key) => Object.hasOwn(frame, key))

const isIntIn = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max

/** Strictly parses a chat client frame; `null` means the socket must be closed. */
export function parseChatClientMessage(data: string | ArrayBuffer): ChatClientMessage | null {
  const frame = readFrame(data)
  if (!frame) return null
  if (frame.type === 'send' && hasExactly(frame, ['type', 'text'])) {
    return typeof frame.text === 'string' ? { type: 'send', text: frame.text } : null
  }
  if (frame.type === 'older' && hasExactly(frame, ['type', 'before'])) {
    return isIntIn(frame.before, 1, Number.MAX_SAFE_INTEGER)
      ? { type: 'older', before: frame.before }
      : null
  }
  return null
}

/** Strictly parses a paint client frame; `null` means the socket must be closed. */
export function parsePaintClientMessage(data: string | ArrayBuffer): PaintClientMessage | null {
  const frame = readFrame(data)
  if (frame?.type !== 'stroke' || !hasExactly(frame, ['type', 'c', 'p'])) return null
  const { c, p } = frame
  if (typeof c !== 'number' || !Array.isArray(p)) return null
  const stroke: Stroke = { c, p }
  return isValidStroke(stroke) ? { type: 'stroke', ...stroke } : null
}
