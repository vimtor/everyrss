# CLI

`feedbrew` uses Incur for commands, help, structured output, and OpenAPI discovery.
From the repository, run `bun run cli` in place of `feedbrew`.

```sh
feedbrew auth
feedbrew add https://www.youtube.com/@veritasium
feedbrew list
feedbrew get youtube --limit 10
feedbrew remove https://www.youtube.com/@veritasium
feedbrew remove <url-id>
```

## Authentication and config

Bare `auth` prompts in this order:

1. **Feed server URL**, pre-filled with `FEEDBREW_URL`, your saved URL, or `http://localhost:8787`.
2. **API token**, masked while typing.

Pass a token to authenticate without prompts, including when stdin is closed:

```sh
feedbrew auth "$TOKEN"
feedbrew auth "$TOKEN" --base-url https://feeds.example.com
```

URL precedence is `--base-url`, `FEEDBREW_URL`, the saved URL, then
`http://localhost:8787`. With `--base-url` and no token, an interactive terminal prompts only
for the token. Without a terminal, a missing token fails immediately with usage.

It checks authenticated management access, then saves:

```json
{
  "url": "http://localhost:8787",
  "apiKey": "your-api-token"
}
```

The file is `$XDG_CONFIG_HOME/feedbrew/config.json`, falling back to
`~/.config/feedbrew/config.json`. Writes are atomic with mode `0600`.
Cancellation or failed authentication leaves the previous configuration intact.

### Moving from myfeed

The command is now `feedbrew`, environment variables use `FEEDBREW_`, and the
config directory is `feedbrew`. Run `feedbrew auth` with your existing API token
and `https://feedbrew.sh` to save the new connection. Existing feed IDs still work.
Prompts go to stderr; output contains the URL and config path, never the token.

The CLI uses API-key authentication. `Authorization: Bearer TOKEN` is the default.
`FEEDBREW_URL` and `FEEDBREW_API_KEY` override saved values. Scripts can set these
variables directly or save them with noninteractive `auth`. Custom API-key
adapters can use `FEEDBREW_API_KEY_HEADER` and `FEEDBREW_API_KEY_SCHEME`. A custom
header defaults to a raw token; `authorization` defaults to Bearer.

## Common commands

| Command              | Result                                                           |
| -------------------- | ---------------------------------------------------------------- |
| `add <url>`          | Registration `{ id, url, feeds }`; equivalent URLs reuse one ID. |
| `remove <url-or-id>` | Deletes the registered URL and retained content.                 |
| `list`               | `{ feeds: [...] }`, including configured feeds with no sources.  |
| `get <feed-id>`      | Feed information and transformed items; JSON by default.         |

`remove` accepts provider aliases such as YouTube handles. Alias lookup may
contact the upstream provider; a canonical URL or registered ID avoids that
lookup. Missing registrations fail without creating anything. Configured feeds
such as `youtube` are defined by plugins; remove their source URLs to change
membership.

`list` follows all catalog pages and returns each feed once, with its ID, title,
and available format paths. `get` calls `/f/{id}/feed.json`, provided by
`json()` from `@feedbrew/plugin/json`. The default Worker installs this renderer.
`--limit` accepts 1–100 items, default 50.

```sh
feedbrew get youtube --limit 5
feedbrew get youtube --format yaml
feedbrew list --json
feedbrew get youtube --filter-output id,title,items
```

Incur supports `--format toon|json|yaml|md|jsonl`, `--json`, `--full-output`, and
`--filter-output`. Commands return structured data; HTTP and validation failures
exit nonzero with structured errors.
All commands support noninteractive use; supply a token to `auth` to skip prompts.

## Low-level commands

```sh
feedbrew api --help
feedbrew api listFeeds --json
feedbrew api listUrls --limit 100 --json
feedbrew api createUrl --url https://www.youtube.com/@veritasium
feedbrew request api/feeds --json
feedbrew request api/urls -X POST -d '{"url":"https://www.youtube.com/@veritasium"}'
```

Both use the same server and API-key configuration. `api` loads the target's
OpenAPI contract. Common commands and root help work independently of OpenAPI
discovery.
