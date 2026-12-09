import { Clock, Effect, Option, Schema } from "effect"
import {
  ApplePodcasts,
  Backend,
  Engine,
  Format,
  RateLimited,
  Server,
  Spotify,
  Transform,
  Twitch,
  Unavailable,
  YouTube,
} from "everyrss/effect"
import type { EveryRssError, StoredSource } from "everyrss/effect"
import appleTouchIcon from "../assets/apple-touch-icon.png"
import favicon from "../assets/favicon.svg"
import og from "../assets/og.png"
import openMonoBold from "../assets/OpenMono-Bold.woff2"
import openMonoRegular from "../assets/OpenMono-Regular.woff2"
import { changelogFeed, changelogMarkdown, changelogPage } from "./changelog.ts"
import { docsMarkdown, docsPage } from "./docs.ts"
import { hosting } from "./hosting.ts"
import landing from "./landing.html"
import { llms, llmsFull } from "./llms.ts"
import { statusJSON, statusPage } from "./status.ts"

type Bindings = Env & {
  readonly SPOTIFY_CLIENT_ID?: string
  readonly SPOTIFY_CLIENT_SECRET?: string
  readonly TWITCH_CLIENT_ID?: string
  readonly TWITCH_CLIENT_SECRET?: string
  readonly YOUTUBE_API_KEY?: string
}

const day = 86_400_000
const cacheControl = "public, max-age=900, stale-while-revalidate=3600"
const notFoundCache = "public, max-age=300"

const usage = `everyrss turns YouTube channels and playlists, podcasts and Twitch channels into feeds.

  https://everyrss.com/youtube/3blue1brown              RSS, long-form videos only
  https://everyrss.com/youtube/3blue1brown/feed.json    JSON Feed
  https://everyrss.com/youtube/3blue1brown/feed.md      Markdown, for LLMs and agents
  https://everyrss.com/youtube/3blue1brown/calendar.ics iCalendar
  https://everyrss.com/youtube/3blue1brown/matter.xml   RSS for Matter
  https://everyrss.com/youtube/3blue1brown/atom.xml     Atom
  https://everyrss.com/youtube/3blue1brown?limit=10     the newest 10 items
  https://everyrss.com/youtube/3blue1brown?since=7d     the items from the last 7 days
  https://everyrss.com/youtube/{playlist ID}            a playlist's videos
  https://everyrss.com/spotify/{show ID}                a show's latest episodes
  https://everyrss.com/apple/{show ID}                  a podcast's latest episodes
  https://everyrss.com/twitch/{login}                   a streamer's past broadcasts
  https://everyrss.com/{any supported link}             redirects to its feed

Add ?include=word1,word2 to keep items, ?exclude=word1,word2 to drop them, or both.
Add ?min=10m or ?max=1h30m to keep items by duration; items with no known duration stay.
Add ?since=12h, ?since=7d or ?since=2w to keep the items published within that span.
Add ?order=oldest for the oldest items the feed holds first; with ?limit=10, the oldest 10.

MCP server for assistants: https://everyrss.com/mcp
Docs for LLMs: https://everyrss.com/llms.txt and https://everyrss.com/llms-full.txt

Source and self-hosting: https://github.com/vimtor/everyrss
`

function setup(env: Bindings) {
  const database = hosting(env.DB)
  const engine = Engine.create({
    store: database.store,
    plugins: [
      // Public feeds first; the API only when YouTube refuses them, such as with its captcha.
      // YouTube's own pages last: servers get its captcha there first, and they're unofficial.
      env.YOUTUBE_API_KEY
        ? Backend.fallback([
            YouTube.rss({ lists: ["videos"] }),
            YouTube.dataAPI({ apiKey: env.YOUTUBE_API_KEY, lists: ["videos"] }),
            YouTube.page({ lists: ["videos"] }),
          ])
        : Backend.fallback([
            YouTube.rss({ lists: ["videos"] }),
            YouTube.page({ lists: ["videos"] }),
          ]),
      // The Web API first; the embed page, with only each show's newest episode, when it fails.
      env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
        ? Backend.fallback([
            Spotify.api({
              clientId: env.SPOTIFY_CLIENT_ID,
              clientSecret: env.SPOTIFY_CLIENT_SECRET,
              market: env.SPOTIFY_MARKET,
            }),
            Spotify.embed(),
          ])
        : Spotify.embed(),
      // Helix first; twitch.tv's own GraphQL API, which needs no key, when it fails.
      env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET
        ? Backend.fallback([
            Twitch.api({
              clientId: env.TWITCH_CLIENT_ID,
              clientSecret: env.TWITCH_CLIENT_SECRET,
            }),
            Twitch.gql(),
          ])
        : Twitch.gql(),
      // Apple's lookup and each show's own feed first; Apple's show pages when either fails.
      Backend.fallback([ApplePodcasts.api(), ApplePodcasts.page()]),
      // Public feeds have no durations; one quota unit per 50 new videos fills them in for ?min=,
      // and says which premieres haven't started yet.
      ...(env.YOUTUBE_API_KEY ? [YouTube.durations({ apiKey: env.YOUTUBE_API_KEY })] : []),
      YouTube.hideShorts(),
      // The videos list has no livestreams, only premieres: hide them until they start, and keep
      // them once they have, which hideLiveStreams() would hide as replays.
      YouTube.hideUpcoming(),
      // A show that uploads its back catalog again would flood readers with old episodes: let up
      // to 5 new items a day through at once, and drip in the rest, newest first.
      Transform.pace(),
      // "0:00 Intro" lines in descriptions and show notes become chapters podcast apps show.
      Transform.chapters(),
      Format.rss(),
      Format.json(),
      Format.markdown(),
      Format.matter(),
      Format.ical(),
      Format.atom(),
    ],
  })
  // Tool calls count as reads, and a read_feed that adds a channel or show is a new feed.
  const mcp = Server.mcp(engine, {
    beforeCall: (request) => limit(env.READS, ipOf(request), "requests"),
    beforeCreate: (request) => beforeCreate(env, database, ipOf(request)),
  })
  return { database, engine, mcp }
}

// One engine per isolate. It holds configuration only, so requests share nothing else.
const instances = new WeakMap<Bindings, ReturnType<typeof setup>>()
const instance = (env: Bindings) => {
  const existing = instances.get(env)
  if (existing) return existing
  const created = setup(env)
  instances.set(env, created)
  return created
}

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  })

function failure(error: EveryRssError) {
  switch (error._tag) {
    case "NotFound":
      return text(error.message, 404, { "cache-control": notFoundCache })
    case "InvalidInput":
      return text(error.message, 400)
    case "RateLimited":
      return text(error.message, 429, { "retry-after": String(Math.ceil(error.retryAfter / 1000)) })
    case "Unavailable":
      return text(error.message, 503, { "retry-after": "3600" })
    case "UpstreamError":
      return text(error.message, 502)
    case "StorageError":
      return text(error.message, 500)
  }
}

const ipOf = (request: Request) => request.headers.get("cf-connecting-ip") ?? "unknown"

const respond = (effect: Effect.Effect<Response, EveryRssError>) =>
  Effect.runPromise(Effect.match(effect, { onFailure: failure, onSuccess: (response) => response }))

const limit = (limiter: RateLimit, key: string, what: string) =>
  Effect.promise(() => limiter.limit({ key })).pipe(
    Effect.flatMap(({ success }) =>
      success
        ? Effect.void
        : Effect.fail(
            new RateLimited({
              message: `Too many ${what}; try again in a minute`,
              retryAfter: 60_000,
            }),
          ),
    ),
  )

/** Limits for adding a channel or show nobody has asked for yet. */
const beforeCreate = (env: Bindings, database: ReturnType<typeof hosting>, ip: string) =>
  Effect.gen(function* () {
    if (env.NEW_SOURCES_ENABLED !== "true")
      return yield* new Unavailable({
        message: "New feeds are paused. Feeds that already exist still work.",
      })
    if ((yield* database.count) >= Number(env.MAX_SOURCES))
      return yield* new Unavailable({
        message: "everyrss is at capacity. Feeds that already exist still work.",
      })
    yield* limit(env.NEW_SOURCES, ip, "new feeds")
  })

async function etag(body: string) {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(body))
  return `W/"${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}"`
}

const notModified = (request: Request, response: Response) => {
  const tag = response.headers.get("etag")
  return tag !== null && request.headers.get("if-none-match") === tag
    ? new Response(null, { status: 304, headers: response.headers })
    : response
}

async function feed(
  request: Request,
  env: Bindings,
  context: ExecutionContext,
  segments: readonly string[],
) {
  const url = new URL(request.url)
  // Each set of filters is its own variant, so filtered feeds don't overwrite each other. Other
  // parameters change nothing, so they can't skip the cache.
  const cacheKey = new Request(url.origin + url.pathname + Server.filterQuery(url.searchParams))
  const [provider = "", ref = "", file] = segments.map((segment) => decodeURIComponent(segment))
  const { database, engine } = instance(env)
  const live = engine.live(file)
  const cached = live ? undefined : await caches.default.match(cacheKey)
  if (cached) {
    // The zone's browser cache TTL rewrites max-age on cached responses; restore ours.
    const restored = new Response(cached.body, cached)
    restored.headers.set("cache-control", cached.status === 404 ? notFoundCache : cacheControl)
    return notModified(request, restored)
  }
  const ip = ipOf(request)
  const response = await respond(
    Effect.gen(function* () {
      yield* limit(env.READS, ip, "requests")
      const source: StoredSource = yield* engine.open(provider, ref, {
        beforeCreate: beforeCreate(env, database, ip),
      })
      const rendered = yield* engine.render(source, file, url.origin + url.pathname, {
        query: url.searchParams,
      })
      const tag = yield* Effect.promise(() => etag(rendered.body))
      yield* Effect.ignore(database.read(source.id, yield* Clock.currentTimeMillis))
      return new Response(rendered.body, {
        headers: {
          "content-type": rendered.contentType,
          "cache-control": rendered.live ? "no-cache" : cacheControl,
          etag: tag,
        },
      })
    }),
  )
  if (live) context.waitUntil(caches.default.delete(cacheKey))
  else if (response.headers.get("cache-control")?.startsWith("public"))
    context.waitUntil(caches.default.put(cacheKey, response.clone()))
  return notModified(request, response)
}

const statusCache = "public, max-age=60"

/** /status and /status.json, cached for a minute so a refresh doesn't cost D1 reads. */
async function status(request: Request, env: Bindings, context: ExecutionContext, json: boolean) {
  const url = new URL(request.url)
  const key = new Request(url.origin + (json ? "/status.json" : "/status"))
  const headers = { "cache-control": statusCache }
  const cached = await caches.default.match(key)
  if (cached) {
    // The zone's browser cache TTL rewrites max-age on cached responses; restore ours.
    const restored = new Response(cached.body, cached)
    restored.headers.set("cache-control", statusCache)
    return restored
  }
  const { database } = instance(env)
  const response = await respond(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const data = yield* database.status(now)
      return json
        ? new Response(statusJSON(data), {
            headers: { ...headers, "content-type": "application/json; charset=utf-8" },
          })
        : new Response(statusPage(data), {
            headers: { ...headers, "content-type": "text/html; charset=utf-8" },
          })
    }),
  )
  if (response.ok) context.waitUntil(caches.default.put(key, response.clone()))
  return response
}

/** Redirects any link to its feed, or answers `{ path }` to clients that ask for JSON, like the home page. */
async function locate(request: Request, env: Bindings, link: string) {
  const { engine } = instance(env)
  const ip = ipOf(request)
  const json = request.headers.get("accept")?.includes("application/json") === true
  // Finding a link's feed adds nothing, so it counts as a read; opening the feed may add a source.
  const response = await respond(
    limit(env.READS, ip, "requests").pipe(
      Effect.andThen(engine.locate(link)),
      Effect.map((path) =>
        json
          ? Response.json({ path })
          : new Response(null, { status: 302, headers: { location: `/${encodeURI(path)}` } }),
      ),
    ),
  )
  if (!json || response.ok) return response
  return Response.json({ error: await response.text() }, { status: response.status })
}

// everyrss.com/https://www.youtube.com/@3blue1brown, and the same without the scheme.
const prefixed =
  /^\/(?:https?:\/\/?|(?:www\.|m\.|music\.)?youtube\.com\/|youtu\.be\/|open\.spotify\.com\/|(?:www\.)?podcasts\.apple\.com\/|(?:www\.|m\.)?twitch\.tv\/)/

const immutable = "public, max-age=31536000, immutable"
const daily = "public, max-age=86400"
const robots = `User-agent: *
Disallow: /mcp

Sitemap: https://everyrss.com/sitemap.xml
`

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${["/", "/docs", "/changelog", "/status"].map((path) => `  <url><loc>https://everyrss.com${path}</loc></url>`).join("\n")}
</urlset>
`

const files = new Map<string, readonly [body: ArrayBuffer | string, type: string, cache: string]>([
  ["/robots.txt", [robots, "text/plain; charset=utf-8", daily]],
  ["/sitemap.xml", [sitemap, "application/xml; charset=utf-8", daily]],
  ["/fonts/OpenMono-Regular.woff2", [openMonoRegular, "font/woff2", immutable]],
  ["/fonts/OpenMono-Bold.woff2", [openMonoBold, "font/woff2", immutable]],
  ["/favicon.svg", [favicon, "image/svg+xml", daily]],
  ["/apple-touch-icon.png", [appleTouchIcon, "image/png", daily]],
  ["/og.png", [og, "image/png", daily]],
])

function home(request: Request) {
  const browser = request.headers.get("accept")?.includes("text/html") === true
  const headers = { "cache-control": "public, max-age=300", vary: "accept" }
  return browser
    ? new Response(landing, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } })
    : text(usage, 200, headers)
}

// Served as markdown to programs that ask for it.
const docsHeaders = { "cache-control": "public, max-age=300" }

/** Whether an Accept header ranks `text/markdown` above `text/html`. */
function prefersMarkdown(accept: string | null) {
  if (accept === null) return false
  /** The quality a client gives a type, from its most specific matching range. */
  const quality = (type: string) => {
    const [group = ""] = type.split("/")
    let found = { specificity: -1, value: 0 }
    for (const entry of accept.split(",")) {
      const [range = "", ...params] = entry.trim().toLowerCase().split(";")
      const specificity = range === type ? 2 : range === `${group}/*` ? 1 : range === "*/*" ? 0 : -1
      if (specificity < 0 || specificity < found.specificity) continue
      const q = params
        .map((param) => param.trim())
        .find((param) => param.startsWith("q="))
        ?.slice(2)
      const value = q === undefined ? 1 : Number(q)
      if (specificity > found.specificity || value > found.value)
        found = { specificity, value: Number.isNaN(value) ? 0 : value }
    }
    return found.value
  }
  return quality("text/markdown") > quality("text/html")
}

function docs(request: Request, html = docsPage, markdown = docsMarkdown) {
  if (prefersMarkdown(request.headers.get("accept")))
    return new Response(markdown, {
      headers: {
        ...docsHeaders,
        "content-type": "text/markdown; charset=utf-8",
        vary: "accept",
      },
    })
  return new Response(html, {
    headers: {
      ...docsHeaders,
      "content-type": "text/html; charset=utf-8",
      vary: "accept",
    },
  })
}

/** Cron runs start every minute; a run stops starting refreshes after this long. */
const refreshBudget = 45_000
/** How long a run holds the sources it claimed, in case it dies before handing them back. */
const refreshLease = 15 * 60_000

const refresh = (env: Bindings) =>
  Effect.gen(function* () {
    const { database, engine } = instance(env)
    const now = yield* Clock.currentTimeMillis
    const due = yield* database.due(now, Number(env.REFRESH_BATCH), refreshLease)
    const results = yield* Effect.forEach(
      due,
      (source) =>
        Effect.gen(function* () {
          // Leave what's left to the next run rather than overlap it.
          if ((yield* Clock.currentTimeMillis) - now > refreshBudget)
            return { _tag: "skipped", id: source.id } as const
          return yield* engine.refresh(source).pipe(
            Effect.matchEffect({
              onFailure: (error) =>
                database.failed(source.id, source.failures, error.message, now).pipe(
                  Effect.as({
                    _tag: "failed",
                    error: `${source.provider}/${source.key}: ${error.message}`,
                  } as const),
                ),
              onSuccess: () => Effect.succeed({ _tag: "refreshed" } as const),
            }),
          )
        }),
      // Workers keep six connections open at once; a few more keep them busy between fetches.
      { concurrency: 10 },
    )
    const skipped = results.flatMap((result) => (result._tag === "skipped" ? [result.id] : []))
    yield* database.release(skipped, yield* Clock.currentTimeMillis)
    yield* database.evict(now - 30 * day, now)
    return {
      due: due.length - skipped.length,
      skipped: skipped.length,
      errors: results.flatMap((result) => (result._tag === "failed" ? [result.error] : [])),
    }
  }).pipe(Effect.orElseSucceed(() => ({ due: 0, skipped: 0, errors: ["refresh did not run"] })))

// Workers Logs indexes the fields of JSON lines, so each request and refresh writes one.
const Cf = Schema.Struct({ country: Schema.String })

interface RequestLog {
  readonly event: "home" | "feed" | "locate" | "mcp" | "other"
  readonly path: string
  readonly provider: string | undefined
  readonly format: string | undefined
  readonly status: number
  readonly landing: boolean
  readonly reader: string | undefined
  readonly subscribers: number | undefined
  readonly country: string | undefined
}

interface RefreshLog {
  readonly event: "refresh"
  readonly due: number
  readonly skipped: number
  readonly failed: number
  readonly errors: readonly string[]
}

const write = (line: RequestLog | RefreshLog) => {
  // @effect-diagnostics-next-line prefer-schema-over-json:off
  const text = JSON.stringify(line)
  console.log(text)
}

function kind(url: URL, provider: string | undefined): RequestLog["event"] {
  if (provider) return "feed"
  if (url.pathname === "/mcp") return "mcp"
  if (prefixed.test(url.pathname) || url.searchParams.has("url")) return "locate"
  return url.pathname === "/" ? "home" : "other"
}

// Feed readers often report their subscriber count in the user agent, like
// "Feedly/1.0 (+http://feedly.com; 12 subscribers)".
function log(request: Request, response: Response) {
  const url = new URL(request.url)
  const agent = request.headers.get("user-agent") ?? ""
  const segments = url.pathname.slice(1).split("/")
  const provider =
    segments[0] === "youtube" ||
    segments[0] === "spotify" ||
    segments[0] === "apple" ||
    segments[0] === "twitch"
      ? segments[0]
      : undefined
  const subscribers = /(\d+)\s+(?:subscribers|readers)/i.exec(agent)?.[1]
  write({
    event: kind(url, provider),
    path: url.pathname,
    provider,
    format: provider ? (segments[2] ?? "rss") : undefined,
    status: response.status,
    // The landing page's dial loads its stations' feeds; those aren't subscribers.
    landing: request.headers.get("referer")?.startsWith(url.origin) === true,
    reader: agent.split(/[\s/;(]/)[0]?.slice(0, 40) || undefined,
    subscribers: subscribers === undefined ? undefined : Number(subscribers),
    country: Option.getOrUndefined(Schema.decodeUnknownOption(Cf)(request.cf))?.country,
  })
}

async function route(request: Request, env: Bindings, context: ExecutionContext) {
  const url = new URL(request.url)
  // MCP clients POST here, and it answers other methods itself. Its answers are never cached.
  if (url.pathname === "/mcp") return Effect.runPromise(instance(env).mcp(request))
  if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed", 405)
  if (url.pathname === "/health") return text("ok", 200)
  if (url.pathname === "/docs/" || url.pathname === "/status/" || url.pathname === "/changelog/")
    return new Response(null, {
      status: 301,
      headers: { location: url.pathname.slice(0, -1) + url.search },
    })
  if (url.pathname === "/status" || url.pathname === "/status.json")
    return status(request, env, context, url.pathname === "/status.json")
  if (url.pathname === "/docs") return docs(request)
  if (url.pathname === "/changelog") return docs(request, changelogPage, changelogMarkdown)
  if (url.pathname === "/changelog.md")
    return new Response(changelogMarkdown, {
      headers: { ...docsHeaders, "content-type": "text/markdown; charset=utf-8" },
    })
  if (url.pathname === "/changelog.xml" || url.pathname === "/changelog.json") {
    const { body, contentType } = changelogFeed(
      url.pathname === "/changelog.xml" ? "changelog.xml" : "changelog.json",
    )
    return new Response(body, { headers: { ...docsHeaders, "content-type": contentType } })
  }
  if (url.pathname === "/docs.md")
    return new Response(docsMarkdown, {
      headers: { ...docsHeaders, "content-type": "text/markdown; charset=utf-8" },
    })
  if (url.pathname === "/llms.txt" || url.pathname === "/llms-full.txt")
    return new Response(url.pathname === "/llms.txt" ? llms : llmsFull, {
      headers: { ...docsHeaders, "content-type": "text/plain; charset=utf-8" },
    })
  if (url.pathname === "/") {
    const link = url.searchParams.get("url")
    return link === null ? home(request) : locate(request, env, link)
  }
  const file = files.get(url.pathname)
  if (file)
    return new Response(file[0], {
      headers: { "content-type": file[1], "cache-control": file[2] },
    })
  if (prefixed.test(url.pathname)) {
    const link = (url.pathname.slice(1) + url.search).replace(/^https?:\/\/?/, "https://")
    return locate(request, env, link.startsWith("https://") ? link : `https://${link}`)
  }
  const segments = url.pathname.slice(1).split("/")
  if (
    segments.length < 2 ||
    segments.length > 3 ||
    segments.some((segment) => !URL.canParse(`x:${segment}`))
  )
    return text("Not found", 404)
  return feed(request, env, context, segments)
}

export default {
  async fetch(request, env, context) {
    const response = await route(request, env, context)
    const path = new URL(request.url).pathname
    if (path !== "/health" && !files.has(path)) log(request, response)
    return response
  },
  async scheduled(_controller, env, context) {
    context.waitUntil(
      Effect.runPromise(refresh(env)).then(
        ({ due, skipped, errors }) =>
          due + skipped > 0 &&
          write({ event: "refresh", due, skipped, failed: errors.length, errors }),
      ),
    )
  },
} satisfies ExportedHandler<Bindings>
