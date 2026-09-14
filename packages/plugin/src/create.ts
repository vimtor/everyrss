import { Schema } from "effect"
import { definePlugin, FeedImage, Identifier } from "@feedbrew/core"
import type { FeedDefinition, Source } from "@feedbrew/core"

export interface CreateOptions {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly link?: string
  readonly image?: typeof FeedImage.Type
  readonly revision?: string
  readonly visibility?: "public" | "private"
  readonly filter: (source: Source) => boolean
}

export function create(options: CreateOptions) {
  Schema.decodeSync(Identifier)(options.id)
  const image =
    options.image === undefined ? undefined : Schema.decodeSync(FeedImage)(options.image)
  const definition = (sources: readonly Source[]): FeedDefinition => {
    const feed: FeedDefinition = {
      id: options.id,
      revision: options.revision ?? "1",
      title: options.name ?? options.id,
      description: options.description ?? `Combined feed: ${options.name ?? options.id}`,
      link: options.link ?? "",
      sourceIds: sources
        .filter(options.filter)
        .map((source) => source.id)
        .sort(),
      visibility: options.visibility ?? "public",
    }
    return image ? { ...feed, image } : feed
  }
  return definePlugin({
    id: `create:${options.id}`,
    version: options.revision ?? "1",
    feeds: [
      {
        id: `create:${options.id}`,
        resolve: (id, sources) => (id === options.id ? definition(sources) : undefined),
        list: (sources) => [definition(sources)],
      },
    ],
  })
}
