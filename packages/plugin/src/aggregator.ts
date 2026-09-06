import { Schema } from "effect"
import { definePlugin, Identifier, InvalidInput } from "@myfeed/core"
import type { FeedDefinition, Source } from "@myfeed/core"

export interface AggregatorOptions {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly link?: string
  readonly revision?: string
  readonly visibility?: "public" | "private"
  readonly filter: (source: Source) => boolean
}

export function aggregator(options: AggregatorOptions) {
  Schema.decodeSync(Identifier)(options.id)
  if (options.id.startsWith("s_") || options.id.startsWith("u_"))
    throw new InvalidInput({ message: "Feed IDs starting with s_ or u_ are reserved for URLs" })
  const definition = (sources: readonly Source[]): FeedDefinition => ({
    id: options.id,
    revision: options.revision ?? "1",
    title: options.name ?? options.id,
    description: options.description ?? `Combined feed: ${options.name ?? options.id}`,
    link: options.link ?? "",
    sourceIds: sources
      .filter(options.filter)
      .map((source) => source.id)
      .sort(),
    visibility: options.visibility ?? "private",
  })
  return definePlugin({
    id: `aggregator:${options.id}`,
    version: options.revision ?? "1",
    feeds: [
      {
        id: `aggregator:${options.id}`,
        resolve: (id, sources) => (id === options.id ? definition(sources) : undefined),
        list: (sources) => [definition(sources)],
      },
    ],
  })
}
