# Plugins

Plugins retrieve content, transform items, define computed feeds, and render output.
Core items are content-neutral. Video-specific metadata belongs to the YouTube
plugin; articles and newsletter issues use the same item contract.

## Fallback

```ts
import { fallback } from "@feedbrew/plugin/fallback"
import { youtubeRSS, youtubeAPI } from "@feedbrew/plugin/youtube"

const youtube = fallback([youtubeAPI({ apiKey: "your-key" }), youtubeRSS()])
```

Use the resulting plugin in `createFeedBrew({ plugins: [...] })`. Each child must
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
import { transform, filter } from "feedbrew"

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
`items`, `freshFor`, `etag`, and `lastModified`, plus optional source artwork as
`image: { url }`. `items: null` means not modified and requires that backend's
previous cached representation. On 304, omitted `image` retains the previous
artwork; `image: null` clears it. A full response without artwork clears it too.
Artwork is validated and cached with the complete retrieval result. A failed
refresh preserves last-good content and artwork together. This works unchanged
inside `fallback()`; artwork belongs to the winning backend.

The fetch state also supplies retained `items`, including content from compatible
backends. A successful full response can return `removed: string[]` of upstream
keys confirmed unavailable. Storage applies these source-scoped removals and
upserts together. A 304 cannot remove items, and a result cannot both publish and
remove the same key. Failed or malformed responses never apply removals.

All backends for a provider must use the same source and item `upstreamKey` values.
Source keys identify a collection; item keys are namespaced content identities,
such as `youtube:VIDEO_ID`. Backends return `FetchedItem` values without a local
ID. The engine generates an alphanumeric Nano ID for `Item.id`; storage preserves
it when the upstream item updates.
Every item references the source being fetched. Keep provider-specific fields
under schema-validated `metadata`. `image` remains an optional JSON object with
`url`, `width`, and `height`. Pass backend settings and credentials through
plugin factories; the public registration request contains only a URL.

`duration` is a common nullable field measured in milliseconds: a nonnegative
safe integer, or null/omitted for unknown or non-media items. Storage normalizes
omitted durations to null. YouTube API and Spotify populate it; RSS does not.
For example, keep videos/episodes of at least ten minutes with:

```ts
filter((item) => item.duration != null && item.duration >= 10 * 60_000)
```

## Feed and renderer plugins

`sources()` generates one public feed per registered URL and is installed
by the SDK by default. Include `sources({ visibility: "private" })` to
require the application's configured authentication.

`create()` defines a feed from the source catalog supplied to feed generation:

```ts
import { create } from "@feedbrew/plugin/create"
import { sources } from "@feedbrew/plugin/sources"

sources()

create({
  id: "science",
  name: "Science",
  image: { url: "https://example.com/science.png" },
  filter: (source) => selectedUrls.includes(source.url),
})
```

Membership changes when URLs are added or removed. Per-URL feed IDs are the
source's generated Nano ID. Aggregates use their configured `id`; aggregate names
remain configuration of the generated view.

Single-source feeds inherit the source's artwork, even with no items. Set
`image: { url }` on `create()` or a `FeedDefinition` to override it. Feeds with
multiple sources use only explicitly configured artwork.

Aggregates also default to public. Configure `visibility: "private"` independently
for each aggregate. Low-level `FeedDefinition` values default to public when
visibility is omitted.

Low-level plugins can register `transforms`, `feedTransforms`, `feeds`, and
`renderers` through `definePlugin()`. Effect callbacks and typed errors are
supported directly. RSS is an ordinary renderer plugin.
Renderer callbacks can return a string or an Effect; Effects run in the engine's
runtime, including its injected clock, and may fail with typed FeedBrew errors.

`rss({ limit: 1 })` caps RSS output at the newest item after transformations.
Without a configured cap, `rss()` uses the request's limit. RSS emits
`application/xml; charset=utf-8`. `XMLBuilder` serializes RSS 2.0 with CDATA
titles and descriptions, item URLs as GUIDs, and publish dates. Item descriptions
contain a plain-text summary (the first paragraph, at most 500 characters),
HTML-escaped inside CDATA. Items omit `content:encoded`, `dc:creator`, and media
thumbnails. Full descriptions, authors, and item images are available through JSON.

The channel includes an RSS `<image>` block when the feed document has
`image: { url }`. Its title and link use the channel's title and link. Build dates
come from item timestamps, keeping output and ETags deterministic.

### Matter renderer

```ts
import { matter } from "@feedbrew/plugin/matter"
import { rss } from "@feedbrew/plugin/rss"

const renderers = [rss(), matter()]
```

`matter()` adds `/f/{id}/matter.xml`, using the same RSS serializer and
`application/xml; charset=utf-8` response type. It stamps `lastBuildDate` with
the engine clock on every render, including empty feeds. RSS dates have
one-second precision: requests in the same second can receive `304`, while
requests in a later second receive a new ETag and body even if items are unchanged.

Upstream retrieval, filtering, branding, and materialized documents stay cached.
Only serialization is time-dependent; item dates, GUIDs, and JSON are unchanged.
`matter({ limit: 1 })` optionally caps output after filtering; the default uses
the normal request limit. Standard `rss()` retains item-based build dates and
stable ETags. Keep `rss()` first if `/f/{id}` should continue redirecting to RSS.

This isolates an experimental Matter freshness workaround, not a confirmed
requirement of Matter's parser. Existing subscriptions must use `matter.xml`
to opt in. The former Worker-specific Lourlo date override has been removed.

### YouTube

```ts
import { rss } from "@feedbrew/plugin/rss"
import { youtubeRSS, hideShorts } from "@feedbrew/plugin/youtube"

const plugins = [youtubeRSS(), hideShorts(), rss()]
```

`youtubeRSS()` retrieves videos and the channel's Open Graph logo from its
canonical YouTube page. `youtubeAPI()` retrieves channel artwork from the Data
API's channel thumbnails. Both work independently or inside
`fallback([youtubeAPI(...), youtubeRSS()])`; no separate branding plugin is needed.
Individual feed titles use the channel name. Artwork shares the source's freshness
and retrieval cache across all feeds and renderers, including empty feeds.
RSS revalidation checks artwork even if the Atom response is 304. Missing or invalid
RSS logos fail the backend attempt; API channels without thumbnails omit artwork.

Retrieval preserves Shorts. Add `hideShorts()` explicitly to remove known Shorts;
it keeps unclassified items by default. Use `hideShorts({ unknown: "drop" })` to
remove those too. RSS classifies upstream `/shorts/` links; watch URLs alone do
not distinguish Shorts.

The API backend reads YouTube's generated Shorts (`UUSH…`) and regular-video
(`UULF…`) playlists to populate `metadata.youtube.kind`. Each refresh reads up
to 50 entries from each playlist, shared across every feed using the source.
Positive Shorts membership takes precedence; positive regular-video membership
marks `video`. Absence from a partial page proves neither. Unmatched current and
archived items retain their previous classification or use `unknown` when none
exists. Duration is never used to guess whether a video is a Short.

The playlist prefixes are undocumented. A missing playlist (404) supplies no
classification evidence. Other HTTP failures, malformed pages, or mismatched
playlist identities abort the refresh, preserving last-good content through the
normal cache/fallback behavior. The existing `hideShorts()` filter remains optional;
retrieval keeps classified Shorts in storage.

`youtubeAPI()` fetches `videos.list` details for up to 50 playlist videos and
rechecks up to 50 retained videos outside that page, in batches of 50. Archive
checks prioritize the oldest metadata observation so the retained catalog is
revisited incrementally. ISO 8601 durations become `duration` in milliseconds. Active
and upcoming broadcasts have null duration until their recording is complete.
`metadata.youtube.liveStatus` is `none`, `upcoming`, `live`, `ended`, or `unknown`.
Completed broadcasts are recognized through `liveStreamingDetails.actualEndTime`,
even when `snippet.liveBroadcastContent` is `none`. Videos omitted from a
successful `videos.list` response are unavailable to the configured API and are
removed from retained content. Present videos with incomplete metadata remain
unknown. Malformed details or a failure in either batch abort the complete refresh.

Video details refresh with provider freshness (15 minutes). Playlist ETags do not
describe live-status changes, so the API backend refetches playlist/video details
on revalidation. Its `updatedAt` records metadata observation time; `publishedAt`
and existing local IDs stay stable. This also allows richer API observations to
update items previously retrieved through RSS.

### Hide livestreams

```ts
import { hideLiveStreams, youtubeAPI } from "@feedbrew/plugin/youtube"

const plugins = [youtubeAPI({ apiKey: "your-key" }), hideLiveStreams({ replays: "hide" }), rss()]
```

Upcoming and active broadcasts are always hidden. `replays` defaults to `"hide"`;
`"keep"` allows completed recordings. Items without usable livestream metadata
pass through, including RSS-only and older items without live status.
YouTube Premieres can share broadcast metadata and are filtered when
YouTube reports them that way.

Filtering is YouTube-only, performs no HTTP requests, and leaves stored content
intact. Decisions are cached by item content and options; a refreshed live status
changes the input and is evaluated again. Duration filters compose with it before
feed sorting and limits. Using RSS first in a fallback chain will normally leave
duration/live status unknown; prefer the API when these fields are needed.

The Worker uses this setup: RSS includes eligible items sorted by publish time
after filtering, using the normal request limit without an additional renderer
cap. A channel with no eligible videos has an empty feed. JSON output includes
the channel image and honors its own request limit.
The RSS structure is covered by fixtures and local verification; ingestion
inside Matter requires testing with Matter itself.

`json()` from `@feedbrew/plugin/json` renders the native FeedBrew document at
`/f/{id}/feed.json` with content type `application/json`. It returns
`{ id, title, description, link, image?, items }`; items preserve local/upstream IDs,
provider metadata, images, and Unix-millisecond timestamps. Like RSS, it applies
the feed's transformations, sorting, limit, visibility, and conditional ETags.
The CLI's `get` command uses this representation. Its schema is included in
OpenAPI. Custom JSON renderers can supply `Renderer.schema` for typed documentation.

## Built-ins

### Spotify podcasts

```ts
import { spotifyAPI } from "@feedbrew/plugin/spotify"

const plugins = [
  spotifyAPI({ clientId: "your-client-id", clientSecret: "your-client-secret", market: "ES" }),
  rss(),
  matter(),
  json(),
]
```

`spotifyAPI()` accepts HTTPS `open.spotify.com/show/{id}` and `/episode/{id}`
URLs, including `intl-…` locale prefixes and tracking queries. Episode links
register the parent show. Canonical identity uses provider `spotify` and the show
ID; item upstream keys are `spotify:EPISODE_ID`. Short links, music, playlists,
and audiobooks are not supported.

Create an app at <https://developer.spotify.com/dashboard>, select Web API, and
configure its Client ID and Client Secret. The app owner needs Spotify Premium
for development-mode API access. Client credentials require no user login,
redirect callback, or user-library scopes. `market` defaults to `US`; the Worker
uses `ES`. Set the market consistently per storage instance. Optional `revision`
invalidates retrieval caches when configuration semantics change.

Retrieval reads at most two 50-slot episode pages per refresh, not the entire
archive. Null and unplayable entries are omitted. Only complete successful
results are published; quota errors honor `Retry-After`, and the engine retains
last-good content when revalidation fails. Content is fresh for 15 minutes.

The injected HTTP adapter must support `post()` for token exchange (`Http.layer`
does). Access tokens are renewed before expiry or once after a `401` and kept
in memory per plugin/HTTP adapter, never in core storage. Cloudflare creates a
plugin/runtime per request, so token reuse is within that request; cached feed
reads need no token. Upstream errors never include token responses or credentials.

Items link to Spotify playback pages; audio downloads/enclosures are not exposed.
Descriptions are plain text, capped at 10,000 characters. Release dates use UTC
midnight (January 1 for year-only dates, first of month for month-only dates).
`metadata.spotify` preserves date precision, original release date, show/episode
IDs, duration, languages, and explicit status. Spotify supplies no update time;
`updatedAt` equals the normalized release date. The show name supplies the author
because development-mode responses no longer include publisher.
The API's `duration_ms` populates the common `duration` field in milliseconds.
The existing `metadata.spotify.durationMs` value is retained for compatibility.

`spotifyAPI()` includes the actual show profile artwork from the show API's
top-level `images` field, including empty individual feeds. Artwork and episode
retrieval share one client, token cache, and 15-minute freshness window. Spotify's
oEmbed player can return the latest episode's thumbnail for a show URL, so it is
not used. Episode images remain item images. Missing artwork is allowed; invalid
artwork or a failed episode page fails the complete refresh.

### Migrating combined retrieval and branding

Remove `youtubeFeed()` and `spotifyFeed()` from imports and plugin lists; those
exports have been removed. `youtubeRSS()`, `youtubeAPI()`, and `spotifyAPI()` now
supply artwork directly. Add `hideShorts()` explicitly if you previously relied
on `youtubeFeed()` filtering. Set aggregate artwork with `create({ ..., image })`
instead of inheriting the newest item's channel or show image.

| Import                           | Exports                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| `feedbrew` or `@feedbrew/plugin` | `transform`, `filter`, `definePlugin`                                                 |
| `@feedbrew/plugin/youtube`       | `youtubeRSS`, `youtubeAPI`, `hideShorts`, `hideLiveStreams`, `HideLiveStreamsOptions` |
| `@feedbrew/plugin/spotify`       | `spotifyAPI`, `SpotifyMetadata`                                                       |
| `@feedbrew/plugin/sources`       | `sources`                                                                             |
| `@feedbrew/plugin/create`        | `create`                                                                              |
| `@feedbrew/plugin/fallback`      | `fallback`                                                                            |
| `@feedbrew/plugin/rss`           | `rss`                                                                                 |
| `@feedbrew/plugin/matter`        | `matter`                                                                              |
| `@feedbrew/plugin/json`          | `json`                                                                                |

YouTube RSS classifies Shorts from upstream `/shorts/` links. The API backend
uses generated-playlist membership; the public video resource has no Shorts flag.
`hideShorts()` keeps unknown items by default; `{ unknown: "drop" } removes them.
