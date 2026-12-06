import { Effect } from "effect"
import { UpstreamError } from "./errors.ts"

export interface HttpReply {
  readonly status: number
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly text: string
}

export interface Http {
  get(
    url: string,
    headers?: Readonly<Record<string, string>>,
  ): Effect.Effect<HttpReply, UpstreamError>
  post(
    url: string,
    body: string,
    headers?: Readonly<Record<string, string>>,
  ): Effect.Effect<HttpReply, UpstreamError>
}

export interface FetchHttpOptions {
  /** The fetch to use. Default: the platform's. */
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>
  readonly timeout?: number
  readonly maxBytes?: number
  readonly userAgent?: string
}

async function readText(response: Response, maxBytes: number) {
  const reader = response.body?.getReader()
  if (!reader) return ""
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new Error("too large")
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** HTTP through the platform's fetch, with a timeout and a response size cap. */
export function fetchHttp(options: FetchHttpOptions = {}): Http {
  const { timeout = 10_000, maxBytes = 8_000_000, userAgent = "everyrss" } = options
  const request = (url: string, init: RequestInit, headers: Readonly<Record<string, string>>) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await (options.fetch ?? fetch)(url, {
          ...init,
          headers: { "user-agent": userAgent, ...headers },
          redirect: "follow",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        })
        return {
          status: response.status,
          url: response.url || url,
          headers: Object.fromEntries(response.headers),
          text: await readText(response, maxBytes),
        }
      },
      catch: () => new UpstreamError({ message: `Could not read ${new URL(url).host}` }),
    })
  return {
    get: (url, headers = {}) => request(url, { method: "GET" }, headers),
    post: (url, body, headers = {}) => request(url, { method: "POST", body }, headers),
  }
}
