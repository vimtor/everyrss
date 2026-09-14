import { DateTime, Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { definePlugin, filter, InvalidInput, UpstreamError } from "@feedbrew/core"
import type { FetchedItem, PluginContext, Source } from "@feedbrew/core"
import { youtubeImage } from "./youtube-image.ts"
import {
  canonicalChannel,
  channelFromUrl,
  channelPattern,
  isWatchVideo,
  matchesYouTube,
  youtubeError,
  YouTubeMetadata,
} from "./youtube-shared.ts"
export { youtubeAPI } from "./youtube-api.ts"
export { hideLiveStreams, HideLiveStreamsOptions } from "./youtube-live.ts"
export { YouTubeMetadata } from "./youtube-shared.ts"

const Link = Schema.Struct({ rel: Schema.String, href: Schema.String })
const Atom = Schema.Struct({
  feed: Schema.Struct({
    title: Schema.String,
    entry: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          videoId: Schema.String,
          title: Schema.String,
          link: Schema.Array(Link),
          published: Schema.DateTimeUtcFromString,
          updated: Schema.DateTimeUtcFromString,
          author: Schema.Struct({ name: Schema.String }),
          group: Schema.Struct({
            description: Schema.optionalKey(Schema.String),
            thumbnail: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
          }),
        }),
      ),
    ),
  }),
})

const parseAtom = Effect.fn("youtube.parseAtom")(function* (text: string) {
  if (text.includes("<!DOCTYPE") || XMLValidator.validate(text) !== true) {
    return yield* new UpstreamError({ message: "YouTube returned invalid XML" })
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    isArray: (_name, path) => path === "feed.entry" || path === "feed.entry.link",
  })
  const raw = yield* Effect.try({
    try: () => parser.parse(text),
    catch: () => new UpstreamError({ message: "Could not parse YouTube XML" }),
  })
  return yield* Schema.decodeUnknownEffect(Atom)(raw).pipe(
    Effect.mapError(
      () => new UpstreamError({ message: "YouTube feed has an unexpected structure" }),
    ),
  )
})

export const parseYouTube = Effect.fn("parseYouTube")(function* (text: string, source: Source) {
  const parsed = yield* parseAtom(text)
  const items: FetchedItem[] = []
  for (const entry of parsed.feed.entry ?? []) {
    const alternate = entry.link.find((link) => link.rel === "alternate")
    if (!alternate) continue
    const url = yield* Effect.try({
      try: () => new URL(alternate.href),
      catch: () => new UpstreamError({ message: "Invalid YouTube video link" }),
    })
    if (url.protocol !== "https:" || !["www.youtube.com", "youtube.com"].includes(url.hostname))
      return yield* new UpstreamError({ message: "Unexpected YouTube video link" })
    const kind = url.pathname.startsWith("/shorts/")
      ? "short"
      : isWatchVideo(url)
        ? "video"
        : "unknown"
    const item: FetchedItem = {
      upstreamKey: `youtube:${entry.videoId}`,
      sourceId: source.id,
      url: url.toString(),
      title: entry.title,
      description: entry.group.description ?? "",
      author: entry.author.name,
      publishedAt: DateTime.toEpochMillis(entry.published),
      updatedAt: DateTime.toEpochMillis(entry.updated),
      metadata: { youtube: { videoId: entry.videoId, channelId: source.upstreamKey, kind } },
    }
    items.push({
      ...item,
      image: {
        url:
          entry.group.thumbnail?.url ??
          `https://i.ytimg.com/vi/${encodeURIComponent(entry.videoId)}/hqdefault.jpg`,
        width: 480,
        height: 360,
      },
    })
  }
  return items
})

const rssUrl = (id: string) =>
  `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(id)}`

const resolveChannel = Effect.fn("youtube.resolveChannel")(function* (
  url: URL,
  context: PluginContext,
) {
  let id = channelFromUrl(url)
  if (id === undefined || id === null) {
    const response = yield* context.http.get(url.toString())
    if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
    id =
      response.text.match(/channel_id=(UC[a-zA-Z0-9_-]{22})/)?.[1] ??
      response.text.match(/"externalId"\s*:\s*"(UC[a-zA-Z0-9_-]{22})"/)?.[1]
  }
  if (!id || !channelPattern.test(id))
    return yield* new InvalidInput({
      message: "Could not resolve channel; use its /channel/UC… URL",
    })
  const response = yield* context.http.get(rssUrl(id))
  if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
  const parsed = yield* parseAtom(response.text)
  return canonicalChannel(id, parsed.feed.title)
})

export function youtubeRSS() {
  return definePlugin({
    id: "youtube-rss",
    version: "4",
    sources: [
      {
        id: "youtube",
        revision: "1",
        backends: [
          {
            id: "youtube-rss",
            revision: "1",
            matches: matchesYouTube,
            resolve: resolveChannel,
            fetch: Effect.fn("youtube.fetch")(function* (source, state, context) {
              const headers: Record<string, string> = {}
              headers.accept = "application/atom+xml"
              if (state.etag !== undefined) headers["if-none-match"] = state.etag
              if (state.lastModified !== undefined)
                headers["if-modified-since"] = state.lastModified
              const response = yield* context.http.get(rssUrl(source.upstreamKey), headers)
              if (response.status !== 200 && response.status !== 304)
                return yield* youtubeError(response, yield* context.now)
              const maxAge =
                response.headers["cache-control"]?.match(/(?:^|,)\s*max-age=(\d+)/)?.[1]
              const cacheControl = response.headers["cache-control"] ?? ""
              const freshFor = /no-cache|no-store/.test(cacheControl)
                ? 0
                : maxAge === undefined
                  ? 15 * 60_000
                  : Math.min(3_600_000, Number(maxAge) * 1_000)
              return {
                items: response.status === 304 ? null : yield* parseYouTube(response.text, source),
                image: yield* youtubeImage(source.upstreamKey, context),
                freshFor,
                etag: response.headers.etag,
                lastModified: response.headers["last-modified"],
              }
            }),
          },
        ],
      },
    ],
  })
}

export function hideShorts(options: { readonly unknown?: "keep" | "drop" } = {}) {
  const behavior = options.unknown ?? "keep"
  return filter(
    (item) => {
      const metadata = Schema.decodeUnknownOption(YouTubeMetadata)(item.metadata.youtube)
      if (metadata._tag === "None") return behavior === "keep"
      return (
        metadata.value.kind === "video" ||
        (metadata.value.kind === "unknown" && behavior === "keep")
      )
    },
    {
      id: "youtube.hide-shorts",
      revision: `2:${behavior}`,
      matches: (source) => source.provider === "youtube",
    },
  )
}
