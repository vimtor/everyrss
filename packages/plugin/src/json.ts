import { Schema } from "effect"
import { definePlugin, FeedDocument } from "@feedbrew/core"

/** The native FeedBrew document: feed information and transformed items. */
export function json() {
  return definePlugin({
    id: "json",
    version: "1",
    renderers: [
      {
        id: "feed.json",
        revision: "1",
        contentType: "application/json; charset=utf-8",
        schema: FeedDocument,
        render: (document: FeedDocument) =>
          JSON.stringify(Schema.encodeSync(FeedDocument)(document)),
      },
    ],
  })
}
