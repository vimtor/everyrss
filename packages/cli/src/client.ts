import { Schema } from "effect"
import { Errors, Fetch } from "incur"
import { FeedDocument, FeedPage, JsonObject, UrlInfo, UrlPage } from "@feedbrew/core"
import type { FeedLink } from "@feedbrew/core"
import type { Config } from "./config.ts"

export function createClient(
  config: Config,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  const header = env.FEEDBREW_API_KEY_HEADER ?? "authorization"
  const scheme =
    env.FEEDBREW_API_KEY_SCHEME ?? (header.toLowerCase() === "authorization" ? "Bearer" : "")
  const source = Fetch.fromRequest(config.url, {
    headers: { [header]: scheme === "" ? config.apiKey : `${scheme} ${config.apiKey}` },
  })
  const remote: Fetch.Handler = async (request) => {
    try {
      return await source.fetch(new Request(request, { signal: AbortSignal.timeout(30_000) }))
    } catch {
      throw new Errors.IncurError({
        code: "CONNECTION_FAILED",
        message: `Could not reach ${config.url}.`,
        hint: "Check the server URL and connection; run feedbrew auth to reconfigure.",
      })
    }
  }

  async function request(path: string, init?: RequestInit) {
    const response = await remote(new Request(`http://localhost${path}`, init))
    if (!response.ok) {
      let message = `Server returned HTTP ${response.status}.`
      const body: unknown = await response.json().catch(() => undefined)
      const error = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))(body)
      if (error._tag === "Some") message = error.value.message
      throw new Errors.IncurError({
        code: `HTTP_${response.status}`,
        message:
          response.status === 401 || response.status === 403
            ? `${message}. Run feedbrew auth to check your API token.`
            : message,
        retryable: response.status >= 500,
      })
    }
    return response
  }

  async function read<A>(schema: Schema.Codec<A>, path: string, init?: RequestInit): Promise<A> {
    const response = await request(path, init)
    try {
      return Schema.decodeUnknownSync(schema)(await response.json())
    } catch {
      throw new Errors.IncurError({
        code: "INVALID_RESPONSE",
        message: "Server returned an invalid response.",
      })
    }
  }

  return {
    remote,
    openapi: () =>
      read(
        Schema.Struct({
          openapi: Schema.String,
          info: JsonObject,
          paths: JsonObject,
          components: Schema.optionalKey(JsonObject),
        }),
        "/openapi.json",
      ),
    verify: () => read(UrlPage, "/api/urls?limit=1"),
    add: (url: string) =>
      read(UrlInfo, "/api/urls", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      }),
    remove: async (reference: string) => {
      await request(`/api/urls/${encodeURIComponent(reference)}`, { method: "DELETE" })
      return { removed: reference }
    },
    list: async () => {
      const feeds: FeedLink[] = []
      let after: string | null = null
      const seen = new Set<string>()
      do {
        const query = new URLSearchParams({ limit: "100" })
        if (after !== null) query.set("after", after)
        const page = await read(FeedPage, `/api/feeds?${query}`)
        feeds.push(...page.items)
        after = page.next
        if (after !== null) {
          if (seen.has(after))
            throw new Errors.IncurError({
              code: "INVALID_RESPONSE",
              message: "Server repeated a pagination cursor.",
            })
          seen.add(after)
        }
      } while (after !== null)
      return { feeds }
    },
    get: (id: string, limit: number) =>
      read(FeedDocument, `/f/${encodeURIComponent(id)}/feed.json?limit=${limit}`),
  }
}
