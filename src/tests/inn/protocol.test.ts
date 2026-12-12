import { describe, expect, it } from 'vitest'
import {
  MAX_FRAME_BYTES,
  parseChatClientMessage,
  parsePaintClientMessage
} from '/@/inn/core/protocol'

const json = (value: unknown) => JSON.stringify(value)

describe('frames', () => {
  const sendOfSize = (bytes: number, char = 'a') => {
    const overhead = json({ type: 'send', text: '' }).length
    return json({ type: 'send', text: char.repeat(bytes - overhead) })
  }

  it('accepts frames up to the size limit', () => {
    expect(parseChatClientMessage(sendOfSize(MAX_FRAME_BYTES - 1))).not.toBeNull()
    expect(parseChatClientMessage(sendOfSize(MAX_FRAME_BYTES))).not.toBeNull()
    expect(parseChatClientMessage(sendOfSize(MAX_FRAME_BYTES + 1))).toBeNull()
  })

  it('measures frames in UTF-8 bytes', () => {
    const frame = json({ type: 'send', text: 'é'.repeat(MAX_FRAME_BYTES / 2) })
    expect(frame.length).toBeLessThan(MAX_FRAME_BYTES)
    expect(parseChatClientMessage(frame)).toBeNull()
  })

  it('rejects binary, non-JSON, and non-object frames', () => {
    expect(parseChatClientMessage(new ArrayBuffer(4))).toBeNull()
    expect(parseChatClientMessage('{"type":"send"')).toBeNull()
    expect(parseChatClientMessage('[]')).toBeNull()
    expect(parseChatClientMessage('null')).toBeNull()
    expect(parseChatClientMessage('"send"')).toBeNull()
  })
})

describe('parseChatClientMessage', () => {
  it('parses send', () => {
    expect(parseChatClientMessage(json({ type: 'send', text: 'hi' }))).toEqual({
      type: 'send',
      text: 'hi'
    })
    expect(parseChatClientMessage(json({ type: 'send', text: 5 }))).toBeNull()
    expect(parseChatClientMessage(json({ type: 'send' }))).toBeNull()
  })

  it('parses older', () => {
    expect(parseChatClientMessage(json({ type: 'older', before: 1 }))).toEqual({
      type: 'older',
      before: 1
    })
    expect(parseChatClientMessage(json({ type: 'older', before: 0 }))).toBeNull()
    expect(parseChatClientMessage(json({ type: 'older', before: 1.5 }))).toBeNull()
    expect(parseChatClientMessage(json({ type: 'older', before: '1' }))).toBeNull()
  })

  it('rejects unknown types and extra keys', () => {
    expect(parseChatClientMessage(json({ type: 'stroke', text: 'hi' }))).toBeNull()
    expect(parseChatClientMessage(json({ type: 'send', text: 'hi', name: 'x' }))).toBeNull()
    expect(parseChatClientMessage('{"type":"send","text":"hi","__proto__":{}}')).toBeNull()
  })
})

describe('parsePaintClientMessage', () => {
  it('parses valid strokes only', () => {
    const stroke = { type: 'stroke', c: 3, p: [10, 10, 20, 20] }
    expect(parsePaintClientMessage(json(stroke))).toEqual(stroke)
    expect(parsePaintClientMessage(json({ ...stroke, c: '3' }))).toBeNull()
    expect(parsePaintClientMessage(json({ ...stroke, p: [10, '10'] }))).toBeNull()
    const overInk = [0, 0, 500, 0, 0, 0, 500, 0, 0, 0]
    expect(parsePaintClientMessage(json({ ...stroke, p: overInk }))).toBeNull()
    expect(parsePaintClientMessage(json({ ...stroke, s: 1 }))).toBeNull()
    expect(parsePaintClientMessage(json({ type: 'tiles', keys: [0] }))).toBeNull()
  })
})
