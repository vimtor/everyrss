import { Effect } from "effect"
import { Forbidden } from "./errors.ts"
import type { MyFeedError } from "./errors.ts"
import type { Principal } from "./schema.ts"
import type { Policy } from "./services.ts"

export interface AuthAdapter {
  readonly authenticate: (request: Request) => Effect.Effect<Principal, MyFeedError>
}

export const defaultPolicy: Policy = {
  authorize: (principal, action, resource) => {
    if (principal.role === "admin") return Effect.void
    if (
      action === "feeds:read" &&
      (principal.role === "anonymous" || principal.feedId === resource)
    )
      return Effect.void
    return Effect.fail(new Forbidden({ message: "This credential cannot perform that operation" }))
  },
}
