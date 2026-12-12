import { describe, expect, it } from 'vitest'
import {
  chatState,
  checkMessage,
  DEFAULT_CHAT_LIMITS,
  MAX_COMBINING_MARKS,
  normaliseMessage,
  recordMessage,
  ROW_OVERHEAD_BYTES,
  type ChatCounters
} from '/@/inn/core/chat'
import { DAY_MS } from '/@/inn/core/rateLimit'

const noon = 20_000 * DAY_MS + DAY_MS / 2
const midnight = 20_001 * DAY_MS

describe('normaliseMessage', () => {
  it('turns line breaks and tabs into single spaces and trims', () => {
    expect(normaliseMessage('  a\r\n\nb\tc\u2028d  ')).toBe('a b c d')
  })

  it('strips control, bidi override, and lone surrogate characters', () => {
    expect(normaliseMessage('a\u0000b\u007fc\u009bd')).toBe('abcd')
    expect(normaliseMessage('\u202Eevil\u202C \u2066x\u2069')).toBe('evil x')
    expect(normaliseMessage('a\uD800b\uDC00c')).toBe('abc')
    expect(normaliseMessage('😀 שלום')).toBe('😀 שלום')
  })

  it('composes to NFC', () => {
    expect(normaliseMessage('e\u0301')).toBe('\u00e9')
  })

  it('caps combining marks per character', () => {
    const marks = (n: number) => 'x' + '\u0335'.repeat(n)
    expect(normaliseMessage(marks(MAX_COMBINING_MARKS - 1))).toBe(marks(MAX_COMBINING_MARKS - 1))
    expect(normaliseMessage(marks(MAX_COMBINING_MARKS))).toBe(marks(MAX_COMBINING_MARKS))
    expect(normaliseMessage(marks(MAX_COMBINING_MARKS + 1))).toBe(marks(MAX_COMBINING_MARKS))
    expect(normaliseMessage(marks(50) + marks(50))).toBe(
      marks(MAX_COMBINING_MARKS) + marks(MAX_COMBINING_MARKS)
    )
  })
})

describe('checkMessage', () => {
  const check = (raw: string, recent: string[] = []) => checkMessage(raw, recent)

  it('rejects empty messages', () => {
    expect(check('')).toEqual({ ok: false, reason: 'empty' })
    expect(check(' \n\u202E ')).toEqual({ ok: false, reason: 'empty' })
  })

  it('rejects messages with nothing visible', () => {
    for (const raw of ['\u200B\u2060\uFEFF', '\u3164', '\u2800', '\uFE0F', '\u00AD \u034F']) {
      expect(check(raw)).toEqual({ ok: false, reason: 'empty' })
    }
    expect(check('hi\u200B').ok).toBe(true)
    expect(check('I ❤️')).toMatchObject({ ok: true, text: 'I ❤️' })
  })

  it('counts code points, not UTF-16 units', () => {
    expect(check('😀'.repeat(499)).ok).toBe(true)
    expect(check('😀'.repeat(500)).ok).toBe(true)
    expect(check('😀'.repeat(501))).toEqual({ ok: false, reason: 'long' })
    expect(check('\u200B'.repeat(501))).toEqual({ ok: false, reason: 'empty' })
  })

  it('caps UTF-8 bytes', () => {
    const limits = { ...DEFAULT_CHAT_LIMITS, maxBytes: 10 }
    expect(checkMessage('é'.repeat(4) + 'a', [], limits).ok).toBe(true)
    expect(checkMessage('é'.repeat(5), [], limits).ok).toBe(true)
    expect(checkMessage('é'.repeat(5) + 'a', [], limits)).toEqual({ ok: false, reason: 'long' })
  })

  it('rejects links but allows bare domains', () => {
    expect(check('see https://example.com')).toEqual({ ok: false, reason: 'link' })
    expect(check('WWW.example.com')).toEqual({ ok: false, reason: 'link' })
    expect(check('ｗｗｗ．example.com')).toEqual({ ok: false, reason: 'link' })
    expect(check('ww\u200Bw.example.com')).toEqual({ ok: false, reason: 'link' })
    expect(check('https:\u2060//example.com')).toEqual({ ok: false, reason: 'link' })
    expect(check('built with node.js, e.g. on example.com').ok).toBe(true)
  })

  it('allows a text 3 times among the latest messages, not 4', () => {
    const others = Array.from({ length: 17 }, (_, i) => `m${i}`)
    const recent = ['hi', 'hi', ...others, 'hi']
    expect(check('hi', recent.slice(0, -1)).ok).toBe(true)
    expect(check('hi', recent)).toEqual({ ok: false, reason: 'repeated' })
    expect(check(' hi\n', recent)).toEqual({ ok: false, reason: 'repeated' })
    expect(check('hi', [...recent, 'm17']).ok).toBe(true)
    expect(check('m0', recent).ok).toBe(true)
  })

  it('returns the normalised text and its storage cost', () => {
    expect(check(' שלום\n')).toEqual({ ok: true, text: 'שלום', cost: 8 + ROW_OVERHEAD_BYTES })
  })
})

describe('chat limits', () => {
  const limits = { ...DEFAULT_CHAT_LIMITS, lifetimeBytes: 1_000, dailyQuota: 3 }
  const counters = (totalBytes: number, count = 0, readonly = false): ChatCounters => ({
    totalBytes,
    today: { day: 20_000, count },
    readonly
  })

  it('budgets enough frames for every send and page request a client may make', () => {
    const { send, older, frames } = DEFAULT_CHAT_LIMITS
    expect(frames.capacity).toBeGreaterThanOrEqual(send.capacity + older.capacity)
    expect(1 / frames.refillMs).toBeGreaterThanOrEqual(1 / send.refillMs + 1 / older.refillMs)
  })

  it('is full from the lifetime cap on', () => {
    expect(chatState(counters(999), noon, limits)).toEqual({ kind: 'open' })
    expect(chatState(counters(1_000), noon, limits)).toEqual({ kind: 'full' })
    expect(chatState(counters(1_001), noon, limits)).toEqual({ kind: 'full' })
  })

  it('rests until midnight UTC once the daily quota is used up', () => {
    expect(chatState(counters(0, 2), noon, limits)).toEqual({ kind: 'open' })
    expect(chatState(counters(0, 3), noon, limits)).toEqual({ kind: 'resting', until: midnight })
    expect(chatState(counters(0, 4), noon, limits)).toEqual({ kind: 'resting', until: midnight })
    expect(chatState(counters(0, 3), midnight, limits)).toEqual({ kind: 'open' })
  })

  it('ranks readonly over full over resting', () => {
    expect(chatState(counters(1_000, 3, true), noon, limits)).toEqual({ kind: 'readonly' })
    expect(chatState(counters(1_000, 3), noon, limits)).toEqual({ kind: 'full' })
  })

  it('counts messages and bytes', () => {
    const { counters: next } = recordMessage(counters(10, 1), 70, noon, limits)
    expect(next).toEqual(counters(80, 2))
    expect(recordMessage(next, 70, midnight, limits).counters.today).toEqual({
      day: 20_001,
      count: 1
    })
  })

  it('alerts once when each threshold is crossed', () => {
    const alerts = (bytes: number, count: number, cost: number) =>
      recordMessage(counters(bytes, count), cost, noon, limits).alerts
    expect(alerts(700, 0, 99)).toEqual([])
    expect(alerts(700, 0, 100)).toEqual(['lifetime-80'])
    expect(alerts(800, 0, 100)).toEqual([])
    expect(alerts(900, 0, 99)).toEqual([])
    expect(alerts(900, 0, 100)).toEqual(['lifetime-100'])
    expect(alerts(1_000, 0, 100)).toEqual([])
    expect(alerts(700, 0, 300)).toEqual(['lifetime-80', 'lifetime-100'])
    expect(alerts(0, 1, 70)).toEqual([])
    expect(alerts(0, 2, 70)).toEqual(['daily-quota'])
    expect(alerts(0, 3, 70)).toEqual([])
  })
})
