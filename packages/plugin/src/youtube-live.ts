import { Schema } from "effect"
import { filter } from "@feedbrew/core"
import { YouTubeMetadata } from "./youtube-shared.ts"

export const HideLiveStreamsOptions = Schema.Struct({
  replays: Schema.optionalKey(Schema.Literals(["hide", "keep"])),
})
export type HideLiveStreamsOptions = typeof HideLiveStreamsOptions.Type

/** Filter YouTube broadcasts using metadata supplied by the retrieval backend. */
export function hideLiveStreams(options: HideLiveStreamsOptions = {}) {
  const parsed = Schema.decodeSync(HideLiveStreamsOptions)(options)
  const replays = parsed.replays ?? "hide"
  return filter(
    (item) => {
      const metadata = Schema.decodeUnknownOption(YouTubeMetadata)(item.metadata.youtube)
      const status = metadata._tag === "Some" ? (metadata.value.liveStatus ?? "unknown") : "unknown"
      switch (status) {
        case "none":
        case "unknown":
          return true
        case "ended":
          return replays === "keep"
        case "upcoming":
        case "live":
          return false
      }
    },
    {
      id: "youtube.hide-live-streams",
      revision: `2:${replays}`,
      matches: (source) => source.provider === "youtube",
    },
  )
}
