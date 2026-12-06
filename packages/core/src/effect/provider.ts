import { definePlugin } from "../plugin-core.ts"
import type { Provider } from "../plugin-core.ts"

/** A plugin with one provider. Its `id` is the first part of its feed paths. */
export const define = (provider: Provider) =>
  definePlugin({ id: provider.id, providers: [provider] })

export type { Fetched, PluginContext as Context, Provider, Resolved } from "../plugin-core.ts"
