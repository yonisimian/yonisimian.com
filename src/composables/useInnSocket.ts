import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CloseCode, PROTOCOL_VERSION } from '/@/inn/core/protocol'

export type InnRoom = 'chat' | 'paint'
/**
 * `open` once the server's first frame arrives; `reload` when the site is older than the server;
 * `crowded` / `ipCrowded` while the room or the visitor's IP has no free socket (it keeps retrying).
 */
export type InnConnection = 'connecting' | 'open' | 'offline' | 'reload' | 'crowded' | 'ipCrowded'

const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
// Long enough to solve an interactive challenge.
const TURNSTILE_TIMEOUT_MS = 120_000
const PING_MS = 30_000
const MIN_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 30_000

interface Turnstile {
  render(
    container: HTMLElement,
    options: {
      sitekey: string
      appearance: 'interaction-only'
      retry: 'never'
      callback: (token: string) => void
      'error-callback': () => void
      'timeout-callback': () => void
    }
  ): string | undefined
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: Turnstile
  }
}

let turnstileScript: Promise<Turnstile> | null = null

function loadTurnstile(): Promise<Turnstile> {
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT
    script.async = true
    // Forgets the script, so the next attempt fetches it again.
    const fail = (message: string) => {
      script.remove()
      turnstileScript = null
      reject(new Error(message))
    }
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : fail('Turnstile is missing')
    script.onerror = () => fail('Turnstile failed to load')
    document.head.append(script)
  })
  return turnstileScript
}

/** Every connection needs a fresh token: they are single-use. */
async function turnstileToken(container: HTMLElement): Promise<string> {
  const turnstile = await loadTurnstile()
  return new Promise((resolve, reject) => {
    let widgetId: string | undefined
    let settled = false
    const settle = (finish: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (widgetId) turnstile.remove(widgetId)
      finish()
    }
    const fail = () => settle(() => reject(new Error('Turnstile failed')))
    const timer = setTimeout(fail, TURNSTILE_TIMEOUT_MS)
    try {
      widgetId = turnstile.render(container, {
        sitekey: import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '',
        appearance: 'interaction-only',
        retry: 'never',
        callback: (token) => settle(() => resolve(token)),
        'error-callback': fail,
        'timeout-callback': fail
      })
    } catch {
      widgetId = undefined
    }
    if (!widgetId) fail()
    // A callback that fired during render couldn't remove the widget yet.
    else if (settled) turnstile.remove(widgetId)
  })
}

/** One live socket to an Inn room: Turnstile, version check, keep-alive pings, and reconnects with backoff. */
export function useInnSocket(room: InnRoom, onMessage: (data: string | ArrayBuffer) => void) {
  const status = ref<InnConnection>('connecting')
  const container = document.createElement('div')
  // Only shows something if Turnstile ever needs an interactive challenge; kept clear of the input.
  container.style.cssText =
    'position: fixed; top: 1rem; left: 50%; transform: translateX(-50%); z-index: 50'
  let socket: WebSocket | null = null
  let failures = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let stopped = false

  async function connect(): Promise<void> {
    const apiUrl = import.meta.env.VITE_INN_API_URL
    if (!apiUrl) {
      status.value = 'offline'
      return
    }
    let token: string
    try {
      token = await turnstileToken(container)
    } catch {
      return retry()
    }
    if (stopped) return
    const url = new URL(`/${room}`, apiUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('v', String(PROTOCOL_VERSION))
    url.searchParams.set('t', token)

    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    socket = ws
    let awaitingPong = false
    ws.onmessage = ({ data }) => {
      awaitingPong = false
      if (data === 'pong') return
      if (status.value !== 'open') {
        status.value = 'open'
        failures = 0
      }
      onMessage(data)
    }
    ws.onclose = ({ code }) => dropped(ws, code)
    pingTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      // No pong since the last ping: the connection is dead even if the browser hasn't noticed.
      if (awaitingPong) {
        ws.close()
        return dropped(ws, 0)
      }
      awaitingPong = true
      ws.send('ping')
    }, PING_MS)
  }

  function dropped(ws: WebSocket, code: number): void {
    if (socket !== ws) return
    socket = null
    clearInterval(pingTimer)
    if (code === CloseCode.reload) {
      status.value = 'reload'
      return
    }
    if (code === CloseCode.restart) failures = 0
    retry(
      code === CloseCode.crowded
        ? 'crowded'
        : code === CloseCode.ipCrowded
          ? 'ipCrowded'
          : undefined
    )
  }

  function retry(waiting?: InnConnection): void {
    if (stopped) return
    status.value = waiting ?? (failures === 0 ? 'connecting' : 'offline')
    const backoff = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** failures)
    failures++
    retryTimer = setTimeout(connect, backoff * (0.5 + Math.random() / 2))
  }

  /** Returns whether the frame went out. */
  function send(data: string): boolean {
    if (status.value !== 'open' || socket?.readyState !== WebSocket.OPEN) return false
    socket.send(data)
    return true
  }

  onMounted(() => {
    document.body.append(container)
    void connect()
  })

  onBeforeUnmount(() => {
    stopped = true
    clearTimeout(retryTimer)
    clearInterval(pingTimer)
    socket?.close(1000)
    socket = null
    container.remove()
  })

  return { status, send }
}
