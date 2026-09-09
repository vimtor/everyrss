# Authentication

The configured adapter authenticates both URL management and private feeds.
Feeds are public by default; `sources({ visibility: "private" })` and
`create({ ..., visibility: "private" })` opt into authentication.

## HTTP Basic

```ts
import { httpBasic } from "@feedbrew/auth/http-basic"

const auth = httpBasic({ username: "admin", password: "your-password" })
```

Send `Authorization: Basic BASE64(username:password)`, or use
`curl -u admin:your-password URL`.

## API key

```ts
import { apiKey } from "@feedbrew/auth/api-key"

const auth = apiKey({ key: "your-api-key", query: "api_key" })
```

This accepts `Authorization: Bearer your-api-key` or `?api_key=your-api-key`.
Omit `query` to accept headers only. The configured key authenticates as an
administrator, with the same access as HTTP Basic.

| Option   | Default                                       | Meaning                                               |
| -------- | --------------------------------------------- | ----------------------------------------------------- |
| `key`    | Required                                      | Shared API credential.                                |
| `header` | `{ name: "authorization", scheme: "Bearer" }` | Header name and optional prefix; `false` disables it. |
| `query`  | Disabled                                      | Query parameter name.                                 |

```ts
// Raw header: X-Api-Key: your-api-key
apiKey({ key: "your-api-key", header: { name: "x-api-key" } })

// Custom scheme: Authorization: Key your-api-key
apiKey({ key: "your-api-key", header: { name: "authorization", scheme: "Key" } })

// Query only: ?key=your-api-key
apiKey({ key: "your-api-key", header: false, query: "key" })
```

Header names and schemes are case-insensitive; keys are exact matches. A supplied
header takes precedence over the query parameter. Empty, invalid, or repeated
query credentials fail with `401`. Missing credentials allow anonymous access
to public feeds. Private feeds and management require authentication, including
redirects and conditional `304` reads. Redirects retain query parameters.

Keys belong to application configuration. Reconfigure the adapter to rotate a
key. Authentication does not use core storage.

## Custom adapters

Implement `AuthAdapter` from `@feedbrew/core`:

- `authenticate(request)` returns an Effect containing a `Principal`. Missing
  credentials return `anonymous`; invalid supplied credentials fail with
  `Unauthorized`. The built-in adapters return an `admin` principal on success.
- `security` optionally describes the supported OpenAPI schemes. Entries are
  alternative credential transports, using standard `http` or `apiKey` objects.
- `challenge` optionally supplies the `WWW-Authenticate` value for `401` responses.

HTTP handling delegates credential extraction to the adapter. The core receives
only principals and applies its policy and feed visibility rules. In-process
callers supply principals directly.
