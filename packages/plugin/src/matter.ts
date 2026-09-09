import { Clock, Effect, Schema } from "effect"
import { definePlugin } from "@feedbrew/core"
import { renderRss, rss, RssOptions } from "./rss.ts"

export function matter(options: RssOptions = {}) {
  const parsed = Schema.decodeSync(RssOptions)(options)
  const revision = `1:${rss(parsed).version}`
  return definePlugin({
    id: "matter",
    version: revision,
    renderers: [
      {
        id: "matter.xml",
        revision,
        contentType: "application/xml; charset=utf-8",
        render: (document, selfUrl) =>
          Effect.gen(function* () {
            // Refresh only the serialized date; upstream and transformed content stay cached.
            return renderRss(document, selfUrl, parsed, yield* Clock.currentTimeMillis)
          }),
      },
    ],
  })
}
