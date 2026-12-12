import { describe, expect, it } from 'vitest'
import {
  addToday,
  BucketMap,
  countToday,
  DAY_MS,
  ipKey,
  restingUntil,
  TokenBucket
} from '/@/inn/core/rateLimit'

describe('TokenBucket', () => {
  const config = { capacity: 5, refillMs: 3_000 }

  it('allows a full burst, then one token per refill period', () => {
    const bucket = new TokenBucket(config, 0)
    for (let i = 0; i < 5; i++) expect(bucket.take(1, 0)).toBe(true)
    expect(bucket.take(1, 0)).toBe(false)
    expect(bucket.take(1, 2_999)).toBe(false)
    expect(bucket.take(1, 3_000)).toBe(true)
    expect(bucket.take(1, 3_000)).toBe(false)
  })

  it('never refills beyond its capacity', () => {
    const bucket = new TokenBucket(config, 0)
    expect(bucket.level(3_600_000)).toBe(5)
    expect(bucket.take(5, 3_600_000)).toBe(true)
    expect(bucket.take(1, 3_600_000)).toBe(false)
  })

  it('charges costs up to the level and refuses anything larger', () => {
    const bucket = new TokenBucket({ capacity: 20_000, refillMs: 0.5 }, 0)
    expect(bucket.take(20_001, 0)).toBe(false)
    expect(bucket.take(20_000, 0)).toBe(true)
    expect(bucket.level(1_000)).toBe(2_000)
    expect(bucket.take(2_001, 1_000)).toBe(false)
    expect(bucket.take(2_000, 1_000)).toBe(true)
  })

  it('does not refill when the clock goes backwards', () => {
    const bucket = new TokenBucket(config, 10_000)
    expect(bucket.take(5, 10_000)).toBe(true)
    expect(bucket.take(1, 0)).toBe(false)
    expect(bucket.take(1, 12_999)).toBe(false)
    expect(bucket.take(1, 13_000)).toBe(true)
  })

  it('can start empty', () => {
    const bucket = new TokenBucket(config, 0, 0)
    expect(bucket.take(1, 0)).toBe(false)
    expect(bucket.take(1, 3_000)).toBe(true)
    expect(bucket.take(1, 3_000)).toBe(false)
  })
})

describe('BucketMap', () => {
  const config = { capacity: 2, refillMs: 1_000 }

  it('keeps one bucket per key', () => {
    const buckets = new BucketMap(config)
    expect(buckets.take('a', 2, 0)).toBe(true)
    expect(buckets.take('a', 1, 0)).toBe(false)
    expect(buckets.take('b', 2, 0)).toBe(true)
  })

  it('prunes full buckets once it grows, keeping drained ones', () => {
    const buckets = new BucketMap(config, 2)
    buckets.take('drained', 2, 0)
    buckets.take('full', 0, 0)
    expect(buckets.size).toBe(2)
    buckets.take('new', 1, 0)
    expect(buckets.size).toBe(2)
    expect(buckets.take('drained', 1, 0)).toBe(false)
  })
})

describe('ipKey', () => {
  it('keeps IPv4 addresses whole', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7')
    expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7')
  })

  it('groups IPv6 addresses by /64', () => {
    expect(ipKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:0DB8:0001:0002::ffff')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(ipKey('2001:db8::1')).toBe(ipKey('2001:db8:0:0:ffff::'))
    expect(ipKey('::1')).toBe('0:0:0:0::/64')
    expect(ipKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
  })
})

describe('daily counts', () => {
  const noon = 20_000 * DAY_MS + DAY_MS / 2
  const midnight = 20_001 * DAY_MS

  it('reset at midnight UTC', () => {
    const today = addToday({ day: 0, count: 0 }, 3, noon)
    expect(countToday(today, noon)).toBe(3)
    expect(countToday(today, midnight - 1)).toBe(3)
    expect(countToday(today, midnight)).toBe(0)
    expect(addToday(today, 1, midnight)).toEqual({ day: 20_001, count: 1 })
  })

  it('rest until the next midnight once the quota is used up', () => {
    expect(restingUntil({ day: 20_000, count: 1_999 }, 2_000, noon)).toBeNull()
    expect(restingUntil({ day: 20_000, count: 2_000 }, 2_000, noon)).toBe(midnight)
    expect(restingUntil({ day: 20_000, count: 2_001 }, 2_000, noon)).toBe(midnight)
    expect(restingUntil({ day: 20_000, count: 2_000 }, 2_000, midnight)).toBeNull()
  })
})
