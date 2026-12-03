import { Effect } from "effect"
import { InvalidInput, UpstreamError } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import type { Http } from "./http.ts"
import type { Feed, Item, Source } from "./schema.ts"

export interface PluginContext {
  readonly http: Http
  readonly now: Effect.Effect<number>
}

export interface Resolved {
  readonly key: string
  readonly url: string
  readonly name: string
  readonly image: string | null
  readonly links?: readonly string[]
}

export interface Fetched {
  readonly items: readonly Item[]
  /** Updated source details, when upstream reports them. */
  readonly name?: string
  readonly image?: string | null
}

/** Where content comes from. Its `id` is also the first path segment of its feeds. */
export interface Provider {
  readonly id: string
  /** Items kept per source, newest first, so feeds outlive short upstream windows. */
  readonly retain?: number
  matches(url: URL): boolean
  /** The path reference for a URL when it's known without network access. */
  ref(url: URL): string | undefined
  /** The URL a path reference stands for. */
  url(ref: string): URL | undefined
  resolve(url: URL, context: PluginContext): Effect.Effect<Resolved, EveryRssError>
  fetch(source: Source, context: PluginContext): Effect.Effect<Fetched, EveryRssError>
}

/** Runs on every item after a refresh. Return null to drop the item. */
export interface Step {
  readonly id: string
  /** Set it to save each item's result, for expensive steps. Change it to recompute. */
  readonly version?: string
  appliesTo?(source: Source): boolean
  apply(
    item: Item,
    source: Source,
    context: PluginContext,
  ): Effect.Effect<Item | null, EveryRssError>
}

export interface Format {
  /** The file name feeds are served under, such as `rss.xml`. */
  readonly file: string
  readonly contentType: string
  /** Renders differently on every request, so it must not be cached. */
  readonly live?: boolean
  render(feed: Feed): string
}

export interface Plugin {
  readonly id: string
  readonly providers?: readonly Provider[]
  readonly steps?: readonly Step[]
  readonly formats?: readonly Format[]
}

export const definePlugin = <const P extends Plugin>(plugin: P): P => plugin

export function registry(plugins: readonly Plugin[]) {
  const unique = <A>(entries: readonly A[], name: (entry: A) => string, kind: string) => {
    const map = new Map<string, A>()
    for (const entry of entries) {
      if (map.has(name(entry)))
        throw new InvalidInput({ message: `Duplicate ${kind}: ${name(entry)}` })
      map.set(name(entry), entry)
    }
    return map
  }
  unique(plugins, (plugin) => plugin.id, "plugin")
  const providers = unique(
    plugins.flatMap((plugin) => plugin.providers ?? []),
    (provider) => provider.id,
    "provider",
  )
  const steps = [
    ...unique(
      plugins.flatMap((plugin) =>
        (plugin.steps ?? []).map((step) => ({ ...step, id: `${plugin.id}/${step.id}` })),
      ),
      (step) => step.id,
      "step",
    ).values(),
  ]
  const formats = unique(
    plugins.flatMap((plugin) => plugin.formats ?? []),
    (format) => format.file,
    "format",
  )
  const first = formats.values().next()
  if (first.done) throw new InvalidInput({ message: "Install a format plugin, for example rss()" })
  return { providers, steps, formats, defaultFormat: first.value }
}

export type Registry = ReturnType<typeof registry>

export interface StepOptions {
  readonly id?: string
  /** Save each item's result under this version, for expensive callbacks such as AI calls. */
  readonly version?: string
  readonly appliesTo?: (source: Source) => boolean
}

type Callback<A> = (item: Item, source: Source) => A | Promise<A>

function step(
  name: string,
  options: StepOptions,
  apply: (item: Item, source: Source) => Effect.Effect<Item | null, UpstreamError>,
): Plugin {
  const id = options.id ?? name
  return {
    id,
    steps: [
      {
        id: name,
        ...(options.version === undefined ? {} : { version: options.version }),
        ...(options.appliesTo === undefined ? {} : { appliesTo: options.appliesTo }),
        apply,
      },
    ],
  }
}

const call = <A>(id: string, callback: Callback<A>, item: Item, source: Source) =>
  Effect.tryPromise({
    try: () => Promise.resolve(callback(item, source)),
    catch: () => new UpstreamError({ message: `Step ${id} failed` }),
  })

/** Keep the items a callback returns true for. */
export const filter = (predicate: Callback<boolean>, options: StepOptions = {}) =>
  step("filter", options, (item, source) =>
    call(options.id ?? "filter", predicate, item, source).pipe(
      Effect.map((keep) => (keep ? item : null)),
    ),
  )

/** Replace each item with what a callback returns, or drop it by returning null. */
export const transform = (callback: Callback<Item | null>, options: StepOptions = {}) =>
  step("transform", options, (item, source) =>
    call(options.id ?? "transform", callback, item, source),
  )
