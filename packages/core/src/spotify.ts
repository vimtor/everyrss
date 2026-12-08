import { Effect, Schema } from "effect"
import { InvalidInput, NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

const idPattern = /^[a-zA-Z0-9]{22}$/
const Image = Schema.Struct({ url: Schema.String })
const Show = Schema.Struct({ id: Schema.String, name: Schema.String, images: Schema.Array(Image) })
const ApiEpisode = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  release_date: Schema.String,
  duration_ms: Schema.Finite,
  explicit: Schema.Boolean,
  language: Schema.optionalKey(Schema.String),
  languages: Schema.optionalKey(Schema.Array(Schema.String)),
  images: Schema.Array(Image),
})
const Episodes = Schema.Struct({ items: Schema.Array(Schema.NullOr(ApiEpisode)) })
const Art = Schema.Array(
  Schema.Struct({ url: Schema.String, maxWidth: Schema.optionalKey(Schema.NullOr(Schema.Finite)) }),
)
const EmbedEpisode = Schema.Struct({
  type: Schema.Literal("episode"),
  id: Schema.String,
  name: Schema.String,
  /** The show's name. */
  subtitle: Schema.String,
  releaseDate: Schema.Struct({ isoString: Schema.String }),
  duration: Schema.Finite,
  isExplicit: Schema.Boolean,
  isTrailer: Schema.optionalKey(Schema.Boolean),
  relatedEntityUri: Schema.String,
  /** The show's artwork. */
  relatedEntityCoverArt: Art,
  /** The episode's artwork. */
  visualIdentity: Schema.optionalKey(Schema.Struct({ image: Art })),
})
const EmbedPage = Schema.fromJsonString(
  Schema.Struct({
    props: Schema.Struct({
      pageProps: Schema.Struct({
        // Set instead of `state` on error pages: 404 for a missing episode, 500 for a missing show.
        status: Schema.optionalKey(Schema.Finite),
        state: Schema.optionalKey(
          Schema.Struct({ data: Schema.Struct({ entity: Schema.Unknown }) }),
        ),
      }),
    }),
  }),
)
const nextData = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
const showUri = /^spotify:show:([a-zA-Z0-9]{22})$/
const browser = {
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
}

/**
 * The widest image, at the Web API's host: the embed serves the same images from its own CDN, and
 * the API's URLs keep both backends' items and shows alike.
 */
function widest(images: Schema.Schema.Type<typeof Art>) {
  const best = images.reduce<(typeof images)[number] | undefined>(
    (found, image) => ((image.maxWidth ?? 0) > (found?.maxWidth ?? -1) ? image : found),
    undefined,
  )
  return (
    best?.url.replace(
      /^https:\/\/image-cdn-[a-z]+\.spotifycdn\.com\/image\//,
      "https://i.scdn.co/image/",
    ) ?? null
  )
}

const Token = Schema.fromJsonString(
  Schema.Struct({ access_token: Schema.String, expires_in: Schema.Finite }),
)

export interface SpotifyOptions {
  readonly clientId: string
  readonly clientSecret: string
  /** Two-letter country code for catalog availability. Default: US. */
  readonly market?: string
}

function failure(response: HttpReply, now: number) {
  if (response.status === 429)
    return new RateLimited({
      message: "Spotify is limiting requests",
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  if (response.status === 404 || response.status === 400)
    return new NotFound({ message: "Show not found on Spotify" })
  return new UpstreamError({ message: `Spotify returned ${response.status}` })
}

/** "2026", "2026-09" and "2026-09-04" all become midnight UTC on their first day. */
const releaseDate = (value: string) => Date.parse(`${value}-01-01`.slice(0, 10) + "T00:00:00Z")

const reference = (url: URL) =>
  /^\/(?:intl-[a-zA-Z-]+\/)?(show|episode)\/([a-zA-Z0-9]{22})\/?$/.exec(url.pathname)

/** What every Spotify backend shares, so they can stand in for each other in `fallback()`. */
const spotifyLinks = {
  id: "spotify",
  name: "Spotify",
  retain: 50,
  matches: (url: URL) =>
    url.protocol === "https:" && url.hostname === "open.spotify.com" && reference(url) !== null,
  ref: (url: URL) => {
    const match = reference(url)
    return match?.[1] === "show" ? match[2] : undefined
  },
  url: (ref: string) =>
    idPattern.test(ref) ? new URL(`https://open.spotify.com/show/${ref}`) : undefined,
} as const

interface Episode {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly show: string
  /** The release day, as the Web API gives it, such as `2026-09-04`. */
  readonly released: string
  readonly duration: number
  readonly image: string | null
  readonly explicit: boolean
  readonly language: string | undefined
}

/** Items alike from every backend, so the same episode keeps one key. */
const episodeItem = (episode: Episode): Item => ({
  key: `spotify:${episode.id}`,
  url: `https://open.spotify.com/episode/${episode.id}`,
  title: episode.title,
  description: episode.description,
  author: episode.show,
  publishedAt: releaseDate(episode.released) || 0,
  duration: episode.duration,
  image: episode.image,
  kind: "episode",
  metadata: { spotify: { episodeId: episode.id, explicit: episode.explicit } },
  ...(episode.language === undefined ? {} : { language: episode.language }),
})

/** Spotify shows through the Spotify Web API, with client credentials. */
export function spotifyAPI(options: SpotifyOptions) {
  if (!options.clientId || !options.clientSecret)
    throw new InvalidInput({ message: "Spotify needs a client ID and secret" })
  const market = options.market ?? "US"
  let token: { value: string; expiresAt: number } | undefined

  const accessToken = Effect.fn("spotify.token")(function* (context: PluginContext) {
    const now = yield* context.now
    if (token && token.expiresAt > now) return token.value
    const response = yield* context.http.post(
      "https://accounts.spotify.com/api/token",
      "grant_type=client_credentials",
      {
        authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
    )
    // A refused client is no reason to say the show is missing, which would stop a fallback.
    if (response.status === 400 || response.status === 401)
      return yield* new UpstreamError({ message: "Spotify refused the client credentials" })
    if (response.status !== 200) return yield* failure(response, now)
    const result = yield* Schema.decodeEffect(Token)(response.text).pipe(
      Effect.mapError(() => new UpstreamError({ message: "Spotify returned an invalid token" })),
    )
    token = { value: result.access_token, expiresAt: now + result.expires_in * 1000 - 60_000 }
    return token.value
  })

  const request = (path: string, context: PluginContext, etag?: string) =>
    Effect.gen(function* () {
      const url = `https://api.spotify.com/v1/${path}${path.includes("?") ? "&" : "?"}market=${market}`
      const send = Effect.gen(function* () {
        const authorization = `Bearer ${yield* accessToken(context)}`
        const headers =
          etag === undefined ? { authorization } : { authorization, "if-none-match": etag }
        return yield* context.http.get(url, headers)
      })
      let response = yield* send
      if (response.status === 401) {
        token = undefined
        response = yield* send
      }
      if (response.status !== 200 && response.status !== 304)
        return yield* failure(response, yield* context.now)
      return response
    })

  const decode = <A>(schema: Schema.Decoder<A>, text: string) =>
    Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new UpstreamError({ message: "Spotify returned unexpected data" })),
    )

  const get = <A>(path: string, schema: Schema.Decoder<A>, context: PluginContext) =>
    request(path, context).pipe(Effect.flatMap((response) => decode(schema, response.text)))

  const provider: Provider = {
    ...spotifyLinks,
    resolve: Effect.fn("spotify.resolve")(function* (url, context) {
      const match = reference(url)
      if (!match?.[2]) return yield* new NotFound({ message: "Not a Spotify show or episode link" })
      const show =
        match[1] === "show"
          ? yield* get(`shows/${match[2]}`, Show, context)
          : (yield* get(`episodes/${match[2]}`, Schema.Struct({ show: Show }), context)).show
      return {
        key: show.id,
        url: `https://open.spotify.com/show/${show.id}`,
        name: show.name,
        image: show.images[0]?.url ?? null,
      }
    }),
    fetch: Effect.fn("spotify.fetch")(function* (source, context) {
      // Spotify answers a repeat request for unchanged episodes with 304, by ETag.
      const path = `shows/${source.key}/episodes?limit=50`
      const response = yield* request(path, context, source.validators[path])
      if (response.status === 304) return { items: [], notModified: true }
      const etag = response.headers.etag
      const page = yield* decode(Episodes, response.text)
      const items = page.items.flatMap((episode): Item[] =>
        episode === null
          ? []
          : [
              episodeItem({
                id: episode.id,
                title: episode.name,
                description: episode.description,
                show: source.name,
                released: episode.release_date,
                duration: episode.duration_ms,
                image: episode.images[0]?.url ?? null,
                explicit: episode.explicit,
                language: episode.language ?? episode.languages?.[0],
              }),
            ],
      )
      return { items, validators: etag === undefined ? {} : { [path]: etag } }
    }),
  }
  return definePlugin({ id: "spotify-api", providers: [provider] })
}

/**
 * Spotify shows through the public embed page, with no key. The page has a show's newest episode
 * only, without its description, so it suits a fallback behind `spotifyAPI()`: retained episodes
 * keep the feed whole. It's not an official API and can change.
 */
export function spotifyEmbed() {
  /** The newest episode on a show's embed page, or the episode on an episode's, with its show. */
  const page = Effect.fn("spotifyEmbed.page")(function* (
    kind: "show" | "episode",
    id: string,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(
      `https://open.spotify.com/embed/${kind}/${id}`,
      browser,
    )
    if (response.status !== 200) return yield* failure(response, yield* context.now)
    const changed = new UpstreamError({ message: "Spotify's embed page changed" })
    const json = nextData.exec(response.text)?.[1]
    if (json === undefined) return yield* changed
    const props = (yield* Schema.decodeEffect(EmbedPage)(json).pipe(Effect.mapError(() => changed)))
      .props.pageProps
    if (props.status === 404)
      return yield* new NotFound({
        message: `${kind === "show" ? "Show" : "Episode"} not found on Spotify`,
      })
    if (props.state === undefined)
      return yield* new UpstreamError({
        message: `Spotify's embed page is not available (${props.status ?? "no data"})`,
      })
    const episode = yield* Schema.decodeUnknownEffect(EmbedEpisode)(props.state.data.entity).pipe(
      Effect.mapError(() => new UpstreamError({ message: "Spotify's embed page has no episode" })),
    )
    const show = showUri.exec(episode.relatedEntityUri)?.[1]
    if (show === undefined || (kind === "show" ? show !== id : episode.id !== id))
      return yield* new UpstreamError({
        message: `Spotify's embed page for ${kind} ${id} has another ${kind === "show" ? "show's episode" : "episode"}`,
      })
    return { show, episode }
  })

  const provider: Provider = {
    ...spotifyLinks,
    resolve: Effect.fn("spotifyEmbed.resolve")(function* (url, context) {
      const match = reference(url)
      if (!match?.[2]) return yield* new NotFound({ message: "Not a Spotify show or episode link" })
      const { show, episode } = yield* page(
        match[1] === "show" ? "show" : "episode",
        match[2],
        context,
      )
      return {
        key: show,
        url: `https://open.spotify.com/show/${show}`,
        name: episode.subtitle,
        image: widest(episode.relatedEntityCoverArt),
      }
    }),
    fetch: Effect.fn("spotifyEmbed.fetch")(function* (source, context) {
      const { episode } = yield* page("show", source.key, context)
      // An episode the feed already has keeps what another backend said about it, such as its
      // description. Validators are left out, so the Web API's ETag stays.
      const known = source.items.some((item) => item.key === `spotify:${episode.id}`)
      if (known || episode.isTrailer === true) return { items: [] }
      return {
        items: [
          episodeItem({
            id: episode.id,
            title: episode.name,
            description: "",
            show: source.name,
            // The Web API dates episodes by their day in UTC.
            released: episode.releaseDate.isoString.slice(0, 10),
            duration: episode.duration,
            image: widest(episode.visualIdentity?.image ?? episode.relatedEntityCoverArt),
            explicit: episode.isExplicit,
            language: undefined,
          }),
        ],
      }
    }),
  }
  return definePlugin({ id: "spotify-embed", providers: [provider] })
}
