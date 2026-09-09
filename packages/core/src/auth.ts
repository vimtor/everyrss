import { Effect } from "effect"
import { Forbidden } from "./errors.ts"
import type { FeedBrewError } from "./errors.ts"
import type { Principal } from "./schema.ts"
import type { Policy } from "./services.ts"

/** OpenAPI-compatible descriptions of the adapter's accepted credentials. */
export type AuthSecurity =
  | { readonly type: "http"; readonly scheme: string }
  | {
      readonly type: "apiKey"
      readonly in: "header" | "query"
      readonly name: string
      readonly description?: string
    }

export interface AuthAdapter {
  /** Missing credentials return anonymous; supplied invalid credentials fail. */
  readonly authenticate: (request: Request) => Effect.Effect<Principal, FeedBrewError>
  readonly security?: Readonly<Record<string, AuthSecurity>>
  readonly challenge?: string
}

export const anonymous: Principal = { subject: "anonymous", role: "anonymous" }

export const defaultPolicy: Policy = {
  authorize: (principal, action) => {
    if (principal.role === "admin" || action === "feeds:read") return Effect.void
    return Effect.fail(new Forbidden({ message: "This credential cannot perform that operation" }))
  },
}
