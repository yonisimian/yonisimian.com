import { utf8Length, type RoomState } from './protocol'
import { addToday, countToday, restingUntil, type BucketConfig, type DailyCount } from './rateLimit'

export interface ChatLimits {
  /** Code points, not graphemes, so client and server count the same. */
  maxCodePoints: number
  maxBytes: number
  /** A message already appearing `maxRepeats` times among this many latest messages is rejected. */
  repeatWindow: number
  maxRepeats: number
  dailyQuota: number
  /** Total of `messageCost` over all stored messages. */
  lifetimeBytes: number
  historyPage: number
  send: BucketConfig
  /** Older pages for the whole room, not per IP, so their rows read stay within a daily budget. */
  older: BucketConfig
  /** Incoming frames per IP, valid or not. Going over closes the socket. */
  frames: BucketConfig
}

export const DEFAULT_CHAT_LIMITS: ChatLimits = {
  maxCodePoints: 500,
  maxBytes: 2048,
  repeatWindow: 20,
  maxRepeats: 3,
  dailyQuota: 2_000,
  lifetimeBytes: 100_000_000,
  historyPage: 50,
  send: { capacity: 5, refillMs: 3_000 },
  older: { capacity: 10, refillMs: 3_000 },
  frames: { capacity: 20, refillMs: 500 }
}

export const ROW_OVERHEAD_BYTES = 64
export const MAX_COMBINING_MARKS = 4

const LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g
// Controls, lone surrogates, and bidi embeddings/overrides/isolates.
const INVISIBLE = /[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/gu
const EXTRA_MARKS = new RegExp(`(\\p{M}{${MAX_COMBINING_MARKS}})\\p{M}+`, 'gu')
// Anything but whitespace, default-ignorables (zero-width, fillers, selectors), and braille blank.
const VISIBLE = /[^\s\p{DI}\u2800]/u
const IGNORABLE = /\p{DI}/gu
const LINK = /:\/\/|www\./

export const normaliseMessage = (raw: string): string =>
  raw
    .replace(LINE_BREAKS, ' ')
    .replace(INVISIBLE, '')
    .normalize('NFC')
    .replace(EXTRA_MARKS, '$1')
    .trim()

export const codePoints = (text: string): number => Array.from(text).length

export const messageCost = (text: string): number => utf8Length(text) + ROW_OVERHEAD_BYTES

export type MessageCheck =
  | { ok: true; text: string; cost: number }
  | { ok: false; reason: 'empty' | 'long' | 'link' | 'repeated' }

/** Normalises and validates a message. `recent` holds the latest stored texts, newest last. */
export function checkMessage(
  raw: string,
  recent: readonly string[],
  limits: ChatLimits = DEFAULT_CHAT_LIMITS
): MessageCheck {
  const text = normaliseMessage(raw)
  if (!VISIBLE.test(text)) return { ok: false, reason: 'empty' }
  if (codePoints(text) > limits.maxCodePoints || utf8Length(text) > limits.maxBytes) {
    return { ok: false, reason: 'long' }
  }
  const linkText = text.normalize('NFKC').replace(IGNORABLE, '').toLowerCase()
  if (LINK.test(linkText)) return { ok: false, reason: 'link' }
  const repeats = recent.slice(-limits.repeatWindow).filter((other) => other === text).length
  if (repeats >= limits.maxRepeats) return { ok: false, reason: 'repeated' }
  return { ok: true, text, cost: messageCost(text) }
}

export interface ChatCounters {
  totalBytes: number
  today: DailyCount
  readonly: boolean
}

export function chatState(
  counters: ChatCounters,
  now: number,
  limits: ChatLimits = DEFAULT_CHAT_LIMITS
): RoomState {
  if (counters.readonly) return { kind: 'readonly' }
  // Writes are accepted while under the cap, so it can be exceeded by at most one message.
  if (counters.totalBytes >= limits.lifetimeBytes) return { kind: 'full' }
  const until = restingUntil(counters.today, limits.dailyQuota, now)
  return until === null ? { kind: 'open' } : { kind: 'resting', until }
}

export type ChatAlert = 'lifetime-80' | 'lifetime-100' | 'daily-quota'

/** Counts a stored message, and reports each alert threshold the moment it is crossed. */
export function recordMessage(
  counters: ChatCounters,
  cost: number,
  now: number,
  limits: ChatLimits = DEFAULT_CHAT_LIMITS
): { counters: ChatCounters; alerts: ChatAlert[] } {
  const next: ChatCounters = {
    ...counters,
    totalBytes: counters.totalBytes + cost,
    today: addToday(counters.today, 1, now)
  }
  const crossed = (before: number, after: number, threshold: number) =>
    before < threshold && after >= threshold
  const alerts: ChatAlert[] = []
  const { lifetimeBytes, dailyQuota } = limits
  if (crossed(counters.totalBytes, next.totalBytes, lifetimeBytes * 0.8)) alerts.push('lifetime-80')
  if (crossed(counters.totalBytes, next.totalBytes, lifetimeBytes)) alerts.push('lifetime-100')
  if (crossed(countToday(counters.today, now), countToday(next.today, now), dailyQuota)) {
    alerts.push('daily-quota')
  }
  return { counters: next, alerts }
}
