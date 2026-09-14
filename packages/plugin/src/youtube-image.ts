import { Effect, Schema } from "effect"
import { XMLParser } from "fast-xml-parser"
import { UpstreamError } from "@feedbrew/core"
import type { PluginContext } from "@feedbrew/core"
import { canonicalChannel, youtubeError } from "./youtube-shared.ts"

const Meta = Schema.Struct({
  meta: Schema.Struct({ property: Schema.String, content: Schema.String }),
})

const channelLogo = Effect.fn("youtube.channelLogo")(function* (html: string) {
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

/** RSS has no channel artwork; retrieve it from the canonical channel page. */
export const youtubeImage = Effect.fn("youtube.image")(function* (
  channelId: string,
  context: PluginContext,
) {
  const response = yield* context.http.get(canonicalChannel(channelId, "").url)
  if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
  return yield* channelLogo(response.text)
})
