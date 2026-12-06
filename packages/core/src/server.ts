import { Effect } from "effect"
import type { Engine as EffectEngine } from "./engine.ts"
import type { EveryRssError } from "./errors.ts"
import type { Engine } from "./index.ts"

export interface HandlerOptions {
  /** Where the handler is mounted, such as `/rss`. Default: the root. */
  readonly basePath?: string
  /** Refresh a source when it's read and its feed is older than this. Default: 15 minutes. */
  readonly refreshAfter?: number
  /** How long readers and CDNs may cache a feed, in seconds. Default: 900. */
  readonly maxAge?: number
}

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  })

function failure(error: EveryRssError) {
  switch (error._tag) {
    case "NotFound":
      return text(error.message, 404)
    case "InvalidInput":
      return text(error.message, 400)
    case "RateLimited":
      return text(error.message, 429, { "retry-after": String(Math.ceil(error.retryAfter / 1000)) })
    case "Unavailable":
      return text(error.message, 503)
    case "UpstreamError":
      return text(error.message, 502)
    case "StorageError":
      return text(error.message, 500)
  }
}

const etag = (body: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-1", new TextEncoder().encode(body))).pipe(
    Effect.map(
      (digest) =>
        `W/"${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}"`,
    ),
  )

/**
 * A Fetch handler serving an engine's feeds, for Bun, Deno, Node, Cloudflare Workers, Hono and
 * anything else that speaks `Request` and `Response`:
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/@3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `defineFeed()`
 * - `/?url={link}`: redirects any supported link to its feed
 */
export function createHandler(engine: Engine | EffectEngine, options: HandlerOptions = {}) {
  const core: EffectEngine = "effect" in engine ? engine.effect : engine
  const base = (options.basePath ?? "").replace(/\/$/, "")
  const open = { maxAge: options.refreshAfter ?? 15 * 60_000 }
  const maxAge = options.maxAge ?? 900

  const respond = (request: Request, url: URL, segments: readonly string[]) =>
    Effect.gen(function* () {
      if (segments.length === 0) {
        const link = url.searchParams.get("url")
        if (link === null)
          return text(
            `Feeds: ${[...core.providers, ...core.feeds.map((id) => `feeds/${id}`)].join(", ")}`,
            200,
          )
        const path = yield* core.locate(link)
        return new Response(null, { status: 302, headers: { location: `${base}/${path}` } })
      }
      const [first = "", second = "", file] = segments
      if (segments.length > 3 || second === "") return text("Not found", 404)
      const target =
        first === "feeds" ? yield* core.feed(second, open) : yield* core.open(first, second, open)
      const rendered = yield* core.render(target, file, url.origin + url.pathname)
      const tag = yield* etag(rendered.body)
      const headers = {
        "content-type": rendered.contentType,
        "cache-control": rendered.live ? "no-cache" : `public, max-age=${maxAge}`,
        etag: tag,
      }
      if (request.headers.get("if-none-match") === tag)
        return new Response(null, { status: 304, headers })
      return new Response(request.method === "HEAD" ? null : rendered.body, { headers })
    }).pipe(Effect.catch((error: EveryRssError) => Effect.succeed(failure(error))))

  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD")
      return text("Method not allowed", 405)
    const url = new URL(request.url)
    if (!url.pathname.startsWith(base)) return text("Not found", 404)
    const segments = url.pathname
      .slice(base.length)
      .split("/")
      .filter((segment) => segment !== "")
      .map((segment) => decodeURIComponent(segment))
    return Effect.runPromise(respond(request, url, segments))
  }
}
