export const text = (status: number, body: string): Response => new Response(body, { status })

export const json = (value: unknown): Response => Response.json(value)

/** Accepts the upgrade only to close it at once, so the client sees the close code. */
export function closeAtOnce(code: number, reason: string): Response {
  const [client, server] = Object.values(new WebSocketPair())
  server.accept()
  server.close(code, reason)
  return new Response(null, { status: 101, webSocket: client })
}
