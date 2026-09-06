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
The public facade bridges operations to Promises and Fetch handlers.

## URL registration

Only `{ url }` is accepted. URL support and canonicalization are determined by
the installed retrieval plugins during the POST operation. Backends supply
canonical keys and upstream names. The facade installs one-feed-per-URL behavior
by default; other plugins can add aggregate views.

Registration is idempotent by `(provider, upstream_key)`. Concurrent
equivalent registrations return the same record. Public responses contain the
URL, ID, and generated feed links; backend identities stay internal.

## Cache-through reads

- Provider freshness drives revalidation. YouTube RSS uses HTTP cache headers,
  falling back to 15 minutes.
- `fallback()` composes ordered retrieval backends for one canonical provider.
  URL resolution and fetching both use the chain.
- Backend cooldowns are shared by backend/configuration identity. Only the backend owning the
  cached representation receives its validators; a switch refetches content.
- All failed backend attempts are retained in the typed fallback error.
- Compatible last-good data is used when revalidation fails. Failures back off
  for 30 seconds; a cold failure returns an error.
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
| `read_tokens`       | Feed-scoped read grants; hashed credentials.                                           |

Deleting a URL cascades to retained items. Item upserts preserve newer upstream
content and retain the existing local ID. D1 uses prepared statements and transactional batches; the storage
contract exposes semantic operations. The memory adapter implements the same
registration, item, lease, cooldown, and token contract.

Sources are unique by `(provider, upstream_key)`. Items have an auto-incrementing
integer `id` plus uniqueness on `(source_id, upstream_key)`. Backends return
`FetchedItem` values without a local ID; storage assigns it. Item upstream keys
are stable, namespaced content identities such as `youtube:VIDEO_ID` and remain
the basis for deduplication and RSS GUIDs. A local item ID never replaces that
upstream identity.

`image` is a nullable JSON object with URL/dimensions. `metadata` is a JSON object
for provider-specific fields. All other common source/item fields have regular
columns. There is no full-record JSON payload or persisted source revision.

`cache_key` identifies a cached computation; `backend_key` identifies a retrieval
backend/configuration for cooldowns. These differ from upstream identity.
The fresh schema is `packages/storage/migrations/0001_schema.sql`.

## Hosting boundary

Each configured storage instance contains one shared source catalog. Authentication
supplies a principal; policy runs inside application operations. Users, teams,
and their registrations belong to the embedding/hosted application.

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
option; the standalone HTTP handler uses its full catalog. A hosted application
must authorize its selections and manage registration deletion separately from
deleting shared core sources.

The Cloudflare adapter owns the runtime lifecycle; other hosts can mount the
standard handler and dispose the application runtime on shutdown.
