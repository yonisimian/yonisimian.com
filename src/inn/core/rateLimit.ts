export const MAX_SOCKETS_PER_ROOM = 200
export const MAX_SOCKETS_PER_IP = 8

export interface BucketConfig {
  capacity: number
  /** Milliseconds to earn back one token. */
  refillMs: number
}

export class TokenBucket {
  private tokens: number
  private updatedAt: number

  constructor(
    private readonly config: BucketConfig,
    now: number,
    tokens = config.capacity
  ) {
    this.tokens = tokens
    this.updatedAt = now
  }

  level(now: number): number {
    const elapsed = Math.max(0, now - this.updatedAt)
    this.tokens = Math.min(this.config.capacity, this.tokens + elapsed / this.config.refillMs)
    this.updatedAt = Math.max(this.updatedAt, now)
    return this.tokens
  }

  take(cost: number, now: number): boolean {
    if (cost > this.level(now)) return false
    this.tokens -= cost
    return true
  }
}

/** Token buckets keyed by client (see `ipKey`). Full buckets are dropped, as they equal fresh ones. */
export class BucketMap {
  private readonly buckets = new Map<string, TokenBucket>()
  private pruneAt: number

  constructor(
    private readonly config: BucketConfig,
    private readonly pruneMin = 1024
  ) {
    this.pruneAt = pruneMin
  }

  get size(): number {
    return this.buckets.size
  }

  take(key: string, cost: number, now: number): boolean {
    let bucket = this.buckets.get(key)
    if (!bucket) {
      if (this.buckets.size >= this.pruneAt) this.prune(now)
      bucket = new TokenBucket(this.config, now)
      this.buckets.set(key, bucket)
    }
    return bucket.take(cost, now)
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.level(now) >= this.config.capacity) this.buckets.delete(key)
    }
    this.pruneAt = Math.max(this.pruneMin, this.buckets.size * 2)
  }
}

/** Rate-limit key for an IP: IPv4 as is, IPv6 grouped by /64 (one attacker owns a whole /64). */
export function ipKey(ip: string): string {
  if (!ip.includes(':')) return ip
  const address = ip.toLowerCase().split('%')[0]
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (mapped) return mapped[1]
  const [head, tail] = address.split('::')
  const headParts = head ? head.split(':') : []
  const tailParts = tail ? tail.split(':') : []
  const gap = tail === undefined ? 0 : 8 - headParts.length - tailParts.length
  const parts = [...headParts, ...Array<string>(Math.max(0, gap)).fill('0'), ...tailParts]
  return `${parts
    .slice(0, 4)
    .map((part) => part.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

export const DAY_MS = 86_400_000

const utcDay = (now: number): number => Math.floor(now / DAY_MS)

/** A counter that resets at 00:00 UTC. */
export interface DailyCount {
  day: number
  count: number
}

export const countToday = ({ day, count }: DailyCount, now: number): number =>
  day === utcDay(now) ? count : 0

export const addToday = (daily: DailyCount, amount: number, now: number): DailyCount => ({
  day: utcDay(now),
  count: countToday(daily, now) + amount
})

/** The next midnight UTC if today's quota is used up, otherwise `null`. */
export const restingUntil = (daily: DailyCount, quota: number, now: number): number | null =>
  countToday(daily, now) >= quota ? (utcDay(now) + 1) * DAY_MS : null
