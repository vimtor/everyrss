# Plugins

Plugins retrieve content, transform items, define computed feeds, and render output.
Core items are content-neutral. Video-specific metadata belongs to the YouTube
plugin; articles and newsletter issues use the same item contract.

## Fallback

```ts
import { fallback } from "@myfeed/plugin/fallback"
import { youtubeRSS, youtubeAPI } from "@myfeed/plugin/youtube"

const youtube = fallback([youtubeRSS(), youtubeAPI({ apiKey: "your-key" })])
```

Use the resulting plugin in `createMyFeed({ plugins: [...] })`. Each child must
provide exactly one logical provider, and all children must share its ID.
Backends run in array order. The first complete, schema-valid result wins.

`UpstreamError`, `Unavailable`, and `RateLimited` allow another backend to run.
Invalid input, authorization, missing-resource, and storage errors stop the
operation. All attempted backend errors are retained in `FallbackError`.

Rate-limit cooldowns are persisted per backend/configuration and shared across
URLs. A fallback result's freshness is capped so the preferred backend can be
retried after its cooldown. ETags and Last-Modified values are tied to the backend
and revision that produced them. Switching backends triggers an unconditional
fetch, preserving canonical item upstream keys and avoiding duplicate items.

The same chain handles URL resolution during registration and later retrieval.
`fallback(backends, { retryCount: 1, retryDelay: 100 })` retries the whole chain
after trying the alternatives, with exponential delay. Defaults: zero retries,
100 ms base delay. An attempt has an 8-second timeout; the chain has a 20-second
budget. Ordinary retrieval plugins work independently, without `fallback()`.

## Generic transformations

```ts
import { transform, filter } from "myfeed"

const plugins = [
  transform((item) => ({ ...item, title: item.title.trim() })),
  filter((item) => !item.title.includes("Sponsored")),
]
```

Both callbacks receive `(item, source, context)` and accept synchronous values
or Promises. `context` provides the injected HTTP client,
clock, and an `AbortSignal`. Transform returns an item; filter returns a boolean.
They run in plugin order before sorting and presentation limits. Multiple
anonymous transforms and filters can coexist.

Unversioned callbacks run on every render; upstream retrieval remains cached.
To enable persistent memoization, declare a revision:

```ts
transform(async (item, source, { signal }) => enrich(item, source, signal), {
  id: "enrichment",
  revision: "model-v2",
  freshFor: 3_600_000,
})
```

Change the revision when implementation or captured configuration changes.
`freshFor` is in milliseconds. `matches(source)` optionally limits the callback
to selected sources. Successful filter drops are memoized too. `hideShorts()`
uses the generic filter with a versioned predicate.

## Retrieval contract

`definePlugin()` accepts source providers with this structure:

```ts
definePlugin({
  id: "articles-api",
  version: "1",
  sources: [
    {
      id: "articles", // Canonical identity namespace shared by compatible backends.
      revision: "1",
      backends: [
        {
          id: "articles-api",
          revision: "1",
          matches: (url) => url.hostname === "example.com",
          resolve: (url, context) => resolveArticleCollection(url, context),
          fetch: (source, validators, context) => fetchArticles(source, validators, context),
        },
      ],
    },
  ],
})
```

`resolve` returns an Effect containing `{ upstreamKey, url, name }`; the name is upstream
metadata used for feed titles. `fetch` returns an Effect containing normalized
`items`, `freshFor`, `etag`, and `lastModified`. `items: null` means not modified
and requires that backend's previous cached representation.

All backends for a provider must use the same source and item `upstreamKey` values.
Source keys identify a collection; item keys are namespaced content identities,
such as `youtube:VIDEO_ID`. Backends return `FetchedItem` values without a local
ID. The engine generates an alphanumeric Nano ID for `Item.id`; storage preserves
it when the upstream item updates.
Every item references the source being fetched. Keep provider-specific fields
under schema-validated `metadata`. `image` remains an optional JSON object with
`url`, `width`, and `height`. Pass backend settings and credentials through
plugin factories; the public registration request contains only a URL.

## Feed and renderer plugins

`sources()` generates one public feed per registered URL and is installed
by the SDK by default. Include `sources({ visibility: "private" })` to
require the application's configured authentication.

`create()` defines a feed from the source catalog supplied to feed generation:

```ts
import { create } from "@myfeed/plugin/create"
import { sources } from "@myfeed/plugin/sources"

sources()

create({
  id: "science",
  name: "Science",
  filter: (source) => selectedUrls.includes(source.url),
})
```

Membership changes when URLs are added or removed. Per-URL feed IDs are the
source's generated Nano ID. Aggregates use their configured `id`; aggregate names
remain configuration of the generated view.

Aggregates also default to public. Configure `visibility: "private"` independently
for each aggregate. Low-level `FeedDefinition` values default to public when
visibility is omitted.

Low-level plugins can register `transforms`, `feedTransforms`, `feeds`, and
`renderers` through `definePlugin()`. Effect callbacks and typed errors are
supported directly. RSS is an ordinary renderer plugin.

`json()` from `@myfeed/plugin/json` renders the native myfeed document at
`/f/{id}/feed.json` with content type `application/json`. It returns
`{ id, title, description, link, items }`; items preserve local/upstream IDs,
provider metadata, images, and Unix-millisecond timestamps. Like RSS, it applies
the feed's transformations, sorting, limit, visibility, and conditional ETags.
The CLI's `get` command uses this representation. Its schema is included in
OpenAPI. Custom JSON renderers can supply `Renderer.schema` for typed documentation.

## Built-ins

| Import                       | Exports                                  |
| ---------------------------- | ---------------------------------------- |
| `myfeed` or `@myfeed/plugin` | `transform`, `filter`, `definePlugin`    |
| `@myfeed/plugin/youtube`     | `youtubeRSS`, `youtubeAPI`, `hideShorts` |
| `@myfeed/plugin/sources`     | `sources`                                |
| `@myfeed/plugin/create`      | `create`                                 |
| `@myfeed/plugin/fallback`    | `fallback`                               |
| `@myfeed/plugin/rss`         | `rss`                                    |
| `@myfeed/plugin/json`        | `json`                                   |

YouTube RSS classifies Shorts from upstream `/shorts/` links. The official Data
API does not supply that classification; its items use `kind: "unknown"`.
`hideShorts()` keeps unknown items by default; `{ unknown: "drop" } removes them.
