import { definePlugin } from "@myfeed/core"
import type { FeedDefinition, Source } from "@myfeed/core"

export function sourceFeeds(options: { readonly visibility?: "public" | "private" } = {}) {
  const definition = (source: Source): FeedDefinition => ({
    id: source.id,
    revision: "1",
    title: source.name,
    description: `Latest items from ${source.name}`,
    link: source.url,
    sourceIds: [source.id],
    visibility: options.visibility ?? "private",
  })

  return definePlugin({
    id: "source-feeds",
    version: "1",
    feeds: [
      {
        id: "source-feeds",
        resolve: (id, sources) => {
          const source = sources.find((entry) => entry.id === id)
          return source ? definition(source) : undefined
        },
        list: (sources) => sources.map(definition),
      },
    ],
  })
}
