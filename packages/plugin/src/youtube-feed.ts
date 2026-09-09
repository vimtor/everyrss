import { Effect, Schema } from "effect"
import { XMLParser } from "fast-xml-parser"
import { definePlugin, filter, UpstreamError } from "@feedbrew/core"
import {
  canonicalChannel,
  channelFromUrl,
  channelPattern,
  isWatchVideo,
  matchesYouTube,
  youtubeError,
  YouTubeMetadata,
} from "./youtube-shared.ts"

const Meta = Schema.Struct({
  meta: Schema.Struct({ property: Schema.String, content: Schema.String }),
})

const channelLogo = Effect.fn("youtubeFeed.channelLogo")(function* (html: string) {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    htmlEntities: true,
  })
  for (const tag of html.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const parsed = yield* Effect.try({
      try: () => Schema.decodeUnknownOption(Meta)(parser.parse(tag.replace(/\/?\s*>$/, "/>"))),
      catch: () => new UpstreamError({ message: "Could not parse YouTube channel metadata" }),
    })
    if (parsed._tag === "None" || parsed.value.meta.property !== "og:image") continue
    const image = yield* Effect.try({
      try: () => new URL(parsed.value.meta.content),
      catch: () => new UpstreamError({ message: "Invalid YouTube channel logo URL" }),
    })
    if (image.protocol !== "https:")
      return yield* new UpstreamError({ message: "Invalid YouTube channel logo URL" })
    return { url: image.toString() }
  }
  return yield* new UpstreamError({ message: "YouTube channel logo is missing" })
})

/** Standard video filtering and channel branding, composed with either retrieval backend. */
export function youtubeFeed() {
  const videos = filter(
    (item) => {
      const metadata = Schema.decodeUnknownOption(YouTubeMetadata)(item.metadata.youtube)
      if (metadata._tag === "Some" && metadata.value.kind === "short") return false
      return URL.canParse(item.url) && isWatchVideo(new URL(item.url))
    },
    { id: "videos", revision: "1", matches: (source) => source.provider === "youtube" },
  )

  return definePlugin({
    id: "youtube-feed",
    version: "2",
    transforms: videos.transforms,
    feedTransforms: [
      {
        id: "channel-branding",
        revision: "1",
        freshFor: 3_600_000,
        apply: Effect.fn("youtubeFeed.brand")(function* (document, context) {
          const link = URL.canParse(document.link) ? new URL(document.link) : undefined
          let channel = link && matchesYouTube(link) ? channelFromUrl(link) : undefined
          if (channel === undefined) {
            const items = [...document.items].sort(
              (a, b) => b.publishedAt - a.publishedAt || a.upstreamKey.localeCompare(b.upstreamKey),
            )
            const metadata = Schema.decodeUnknownOption(Schema.Array(YouTubeMetadata))(
              items.map((item) => item.metadata.youtube),
            )
            if (metadata._tag === "None" || metadata.value.length === 0) return document
            channel = metadata.value[0]!.channelId
          }
          if (!channel || !channelPattern.test(channel)) return document
          const canonical = canonicalChannel(channel, document.title)
          const response = yield* context.http.get(canonical.url)
          if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
          const image = yield* channelLogo(response.text)
          return {
            ...document,
            link: document.link || canonical.url,
            image,
          }
        }),
      },
    ],
  })
}
