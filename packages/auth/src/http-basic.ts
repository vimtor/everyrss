import { Effect } from "effect"
import { Unauthorized } from "@myfeed/core"
import type { AuthAdapter } from "@myfeed/core"

export interface HttpBasicOptions {
  readonly username: string
  readonly password: string
}

export function httpBasic(options: HttpBasicOptions): AuthAdapter {
  if (options.password.length === 0)
    throw new Unauthorized({ message: "A management password is required" })
  return {
    authenticate: Effect.fn("httpBasic.authenticate")(function* (request) {
      const authorization = request.headers.get("authorization")
      if (!authorization || authorization.slice(0, 6).toLowerCase() !== "basic ")
        return yield* new Unauthorized({ message: "HTTP Basic authentication is required" })
      const supplied = yield* Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(authorization.slice(6)), (char) => char.charCodeAt(0)),
          ),
        catch: () => new Unauthorized({ message: "Invalid credentials" }),
      })
      const hash = (value: string) =>
        Effect.tryPromise({
          try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
          catch: () => new Unauthorized({ message: "Could not verify credentials" }),
        })
      const actual = new Uint8Array(yield* hash(supplied))
      const expected = new Uint8Array(yield* hash(`${options.username}:${options.password}`))
      let difference = 0
      for (let index = 0; index < expected.length; index++)
        difference |= actual[index]! ^ expected[index]!
      if (difference !== 0) return yield* new Unauthorized({ message: "Invalid credentials" })
      return { subject: options.username, role: "admin" }
    }),
  }
}
