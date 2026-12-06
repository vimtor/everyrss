import { definePlugin } from "../promise-plugin.ts"
import type { Provider } from "../promise-plugin.ts"

/** A plugin with one provider, written as async functions. Its `id` is the first part of its feed paths. */
export const define = (provider: Provider) =>
  definePlugin({ id: provider.id, providers: [provider] })

export type { Provider, PluginContext as Context } from "../promise-plugin.ts"
export type { Fetched, Resolved } from "../plugin-core.ts"
