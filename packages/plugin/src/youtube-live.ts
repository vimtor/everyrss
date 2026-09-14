import { Schema } from "effect"
import { filter } from "@feedbrew/core"
import { YouTubeMetadata } from "./youtube-shared.ts"

export const HideLiveStreamsOptions = Schema.Struct({
  replays: Schema.optionalKey(Schema.Literals(["hide", "keep"])),
  unknown: Schema.optionalKey(Schema.Literals(["keep", "drop"])),
})
export type HideLiveStreamsOptions = typeof HideLiveStreamsOptions.Type

/** Filter YouTube broadcasts using metadata supplied by the retrieval backend. */
export function hideLiveStreams(options: HideLiveStreamsOptions = {}) {
  const parsed = Schema.decodeSync(HideLiveStreamsOptions)(options)
  const replays = parsed.replays ?? "hide"
  const unknown = parsed.unknown ?? "keep"
  return filter(
    (item) => {
      const metadata = Schema.decodeUnknownOption(YouTubeMetadata)(item.metadata.youtube)
      const status = metadata._tag === "Some" ? (metadata.value.liveStatus ?? "unknown") : "unknown"
      switch (status) {
        case "none":
          return true
        case "ended":
          return replays === "keep"
        case "unknown":
          return unknown === "keep"
        case "upcoming":
        case "live":
          return false
      }
    },
    {
      id: "youtube.hide-live-streams",
      revision: `1:${replays}:${unknown}`,
      matches: (source) => source.provider === "youtube",
    },
  )
}
