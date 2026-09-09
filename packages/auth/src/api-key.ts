import { Effect } from "effect"
import { anonymous, InvalidInput, Unauthorized } from "@feedbrew/core"
import type { AuthAdapter, AuthSecurity } from "@feedbrew/core"
import { verifySecret } from "./credentials.ts"

export interface ApiKeyOptions {
  readonly key: string
  /** Defaults to Authorization: Bearer KEY. Custom headers use the raw key unless a scheme is set. */
  readonly header?: { readonly name: string; readonly scheme?: string } | false
  /** Optional query parameter name. Disabled by default. */
  readonly query?: string
}

export function apiKey(options: ApiKeyOptions): AuthAdapter {
  if (options.key.length === 0) throw new InvalidInput({ message: "An API key is required" })
  const header = options.header ?? { name: "authorization", scheme: "Bearer" }
  if (header === false && options.query === undefined)
    throw new InvalidInput({ message: "An API key header or query parameter is required" })
  const headerName = header === false ? undefined : header.name.toLowerCase()
  const scheme = header === false ? undefined : header.scheme
  const httpName = /^[!#$%&'*+.^_`|~\w-]+$/
  if (headerName !== undefined && !httpName.test(headerName))
    throw new InvalidInput({ message: "Invalid API key header name" })
  if (scheme !== undefined && !httpName.test(scheme))
    throw new InvalidInput({ message: "Invalid API key header scheme" })
  if (options.query !== undefined && options.query.trim().length === 0)
    throw new InvalidInput({ message: "An API key query parameter name is required" })

  const security: Record<string, AuthSecurity> = {}
  if (headerName !== undefined) {
    security.apiKeyHeader =
      headerName === "authorization" && scheme !== undefined
        ? { type: "http", scheme: scheme.toLowerCase() }
        : {
            type: "apiKey",
            in: "header",
            name: headerName,
            description: scheme === undefined ? "Supply the API key." : `Supply ${scheme} KEY.`,
          }
  }
  if (options.query !== undefined)
    security.apiKeyQuery = { type: "apiKey", in: "query", name: options.query }

  return {
    security,
    challenge: `${headerName === "authorization" && scheme !== undefined ? scheme : "ApiKey"} realm="feedbrew"`,
    authenticate: Effect.fn("apiKey.authenticate")(function* (request) {
      const headerValue = headerName === undefined ? null : request.headers.get(headerName)
      let supplied: string | null
      if (headerValue !== null) {
        const prefix = scheme === undefined ? "" : `${scheme} `
        if (headerValue.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase())
          return yield* new Unauthorized({ message: "Invalid API key header scheme" })
        supplied = headerValue.slice(prefix.length)
      } else {
        const values =
          options.query === undefined ? [] : new URL(request.url).searchParams.getAll(options.query)
        if (values.length > 1) return yield* new Unauthorized({ message: "Supply one API key" })
        supplied = values[0] ?? null
      }
      if (supplied === null) return anonymous
      if (supplied.length === 0)
        return yield* new Unauthorized({ message: "An API key is required" })
      yield* verifySecret(supplied, options.key)
      return { subject: "api-key", role: "admin" }
    }),
  }
}
