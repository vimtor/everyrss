import { definePlugin } from "@feedbrew/core"
import type { FeedDefinition, Source } from "@feedbrew/core"

export function sources(options: { readonly visibility?: "public" | "private" } = {}) {
  const definition = (source: Source): FeedDefinition => ({
    id: source.id,
    revision: "1",
    title: source.name,
    description: `Latest items from ${source.name}`,
    link: source.url,
    sourceIds: [source.id],
    visibility: options.visibility ?? "public",
  })

  return definePlugin({
    id: "sources",
    version: "1",
    feeds: [
      {
        id: "sources",
        resolve: (id, catalog) => {
          const source = catalog.find((entry) => entry.id === id)
          return source ? definition(source) : undefined
        },
        list: (catalog) => catalog.map(definition),
      },
    ],
  })
}
