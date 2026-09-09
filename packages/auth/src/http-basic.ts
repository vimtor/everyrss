import { Effect } from "effect"
import { anonymous, Unauthorized } from "@feedbrew/core"
import type { AuthAdapter } from "@feedbrew/core"
import { verifySecret } from "./credentials.ts"

export interface HttpBasicOptions {
  readonly username: string
  readonly password: string
}

export function httpBasic(options: HttpBasicOptions): AuthAdapter {
  if (options.password.length === 0)
    throw new Unauthorized({ message: "A management password is required" })
  return {
    security: { basic: { type: "http", scheme: "basic" } },
    challenge: 'Basic realm="feedbrew", charset="UTF-8"',
    authenticate: Effect.fn("httpBasic.authenticate")(function* (request) {
      const authorization = request.headers.get("authorization")
      if (authorization === null) return anonymous
      if (authorization.slice(0, 6).toLowerCase() !== "basic ")
        return yield* new Unauthorized({ message: "HTTP Basic authentication is required" })
      const supplied = yield* Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(authorization.slice(6)), (char) => char.charCodeAt(0)),
          ),
        catch: () => new Unauthorized({ message: "Invalid credentials" }),
      })
      yield* verifySecret(supplied, `${options.username}:${options.password}`)
      return { subject: options.username, role: "admin" }
    }),
  }
}
