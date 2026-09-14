# Engine architecture

The public API registers URLs and returns plugin-generated feed links. Canonical
sources are internal persistence records. Items are content-neutral; provider
details live in `metadata`.

```text
principal → authorize → resolve URL through retrieval backends → persist identity

principal → authorize → select feed → load/revalidate URLs through ordered backends
  → item transformations → deduplicate → document transformations → sort → limit → render
```

`Engine` is an Effect service. Infrastructure is supplied through `Storage`,
`Http`, `Crypto`, and `Clock`. Expected failures are schema-defined errors.
The `feedbrew` SDK in `packages/sdk` bridges operations to Promises and Fetch handlers.

## URL registration

Only `{ url }` is accepted. URL support and canonicalization are determined by
the installed retrieval plugins during the POST operation. Backends supply
canonical keys and upstream names. The SDK installs `sources()` for one-feed-per-URL
behavior by default; `create()` defines feeds from selected sources.

Registration is idempotent by `(provider, upstream_key)`. Concurrent
equivalent registrations return the same record. Public responses contain the
URL, ID, and generated feed links; backend identities stay internal.

## Cache-through reads

- Provider freshness drives revalidation. YouTube RSS uses HTTP cache headers,
  falling back to 15 minutes.
- The `@feedbrew/plugin/fallback` plugin composes ordered retrieval backends for one canonical provider.
  URL resolution and fetching both use the chain.
- Backend cooldowns are shared by backend/configuration identity. Only the backend owning the
  cached representation receives its validators; a switch refetches content.
- All failed backend attempts are retained in the typed fallback error.
- Compatible last-good data is used when revalidation fails. Failures back off
  for 30 seconds; a cold failure returns an error.
- Retrieval snapshots include optional source artwork, validated before item writes
  and published with the winning backend's validators. A 304 retains omitted artwork;
  an explicit null clears it. Full responses replace artwork along with content.
- Single-source feeds inherit source artwork, including empty feeds. A feed
  definition's explicit `image` takes precedence; multi-source feeds do not pick
  an arbitrary source's image.
- Backends receive retained items and can explicitly report unavailable upstream
  keys. Source-scoped removals and item upserts share one storage operation (a
  transactional batch in D1); failed retrievals apply neither. Missing items in
  a bounded feed are retained unless the backend explicitly confirms unavailability.
- Versioned item and document transformations are memoized by input content,
  source context, and plugin revision. Successful drops are cached.
- Generic callback plugins without a revision execute each render. They bypass
  derived feed snapshots, while source caching remains active.
- Feed snapshot keys include source selection, source data, and plugin versions.
  Successful snapshots have a one-second coalescing window and at most 100 items.
- Deduplication uses stable content identities and prefers the newest item.
  Output limits are applied after filtering and sorting.

Source fetching runs with concurrency 4; item processing runs with concurrency 4
per active source. A backend has an 8-second timeout; a retrieval chain has a
20-second budget. Cache computations have a 25-second budget and a 30-second
lease. Readers wait up to 12 seconds for a competing computation before using a
compatible cached value or returning `503`.

Lease ownership fences cache publication. Interrupted computations release their
lease; process termination recovers through expiry. Required transformations
must succeed before a feed document is published.

Work occurs when content is requested. Inactive URLs can miss content that
disappears from an upstream feed's finite recent window. Transformations should
be repeatable: interruption after an external call but before cache publication
can cause that call to run again.

## Storage

| Table               | Contents                                                                               |
| ------------------- | -------------------------------------------------------------------------------------- |
| `sources`           | Local ID, provider, upstream key, canonical URL, upstream name, timestamps.            |
| `items`             | Generated local ID, source ID, upstream key, content columns, JSON image and metadata. |
| `cache_entries`     | Retrieval state, transformation results, snapshots, leases.                            |
| `backend_cooldowns` | Retrieval backend retry times.                                                         |

Deleting a URL cascades to retained items. Item upserts preserve newer upstream
content and retain the existing local ID. D1 uses prepared statements and transactional batches; the storage
contract exposes semantic operations. The memory adapter implements the same
registration, item, lease, and cooldown contract.

Sources are unique by `(provider, upstream_key)`. Sources and items have
21-character alphanumeric Nano IDs stored as text. Items additionally have
uniqueness on `(source_id, upstream_key)`. Backends return `FetchedItem` values
without a local ID; the engine assigns one through the injected `Crypto.id`
service before writing. Storage preserves existing IDs during upserts. Item upstream keys
are stable, namespaced content identities such as `youtube:VIDEO_ID` and remain
the basis for deduplication and RSS GUIDs. A local item ID never replaces that
upstream identity.

`duration` is a nullable integer column in milliseconds, constrained to a
nonnegative safe integer. API providers supply it; unknown/non-media durations
are null. Custom/older plugin values may omit the field and storage normalizes
them to null. Item upserts preserve duration under the same timestamp rules as
other content fields.

`image` is a nullable JSON object with URL/dimensions. `metadata` is a JSON object
for provider-specific fields. All other common source/item fields have regular
columns. There is no full-record JSON payload or persisted source revision.

`cache_key` identifies a cached computation; `backend_key` identifies a retrieval
backend/configuration for cooldowns. These differ from upstream identity.
Cache lease owners use the same Nano ID generator as sources and items.
Apply `packages/storage/migrations` in order for the current schema.
`0003_item_duration.sql` adds duration and backfills valid Spotify values from
stored metadata, preserving source/item IDs and the existing metadata.

## Authentication and visibility

Feed definitions default to public. `visibility: "private"` requires an
authenticated principal. URL management requires authentication; the default
policy permits administrators. Policy and visibility checks run before retrieval
or serving cached content, for HTTP and in-process operations alike.

The HTTP boundary uses one configured `AuthAdapter` for management and feeds.
Adapters extract credentials, return an anonymous principal when absent, and
reject invalid credentials. Built-in adapters support HTTP Basic and API keys
via configurable headers or query parameters. Authentication credentials are
application configuration, independent of core storage.

## Application boundaries

The **engine** is the embeddable library. Each configured storage instance contains
one shared source catalog, with shared items, retrieval caches, and refresh leases.
Authentication supplies a principal; policy runs inside engine operations.

The **server** composes the engine with plugins, storage, and authentication to
provide a self-hostable HTTP application. It manages URLs in its catalog and uses
the whole catalog for feed generation. Cloudflare Workers and D1 are one server
deployment target.

**Managed cloud** is the future paid service built on the same engine. It will
own accounts, teams, billing, and per-account registrations. Those registrations
will reference shared engine sources and determine authorized source selections.

An embedding application can supply its authorized catalog to feed operations:

```ts
await feed.api.render(principal, {
  id: "youtube",
  sourceIds: authorizedSourceIds,
  format: "rss.xml",
  limit: 50,
  selfUrl: "https://example.com/f/youtube/rss.xml",
})
```

Feed providers resolve against this selection. Omission uses the whole catalog;
an empty array selects no sources. Missing source IDs fail explicitly. The
selection affects feed snapshot keys, while raw source caches and refresh leases
are shared across selections and callers. Selection is an in-process embedding
option; the server's HTTP handler uses its full catalog. An application with
per-account registrations authorizes its selections. Unfollowing a source removes
that application's registration; deleting a shared engine source is a separate
catalog lifecycle operation.

The Cloudflare adapter owns the runtime lifecycle; other hosts can mount the
standard handler and dispose the application runtime on shutdown.
