import { Effect } from "effect"
import { Unauthorized } from "@feedbrew/core"

const digest = (value: string) =>
  Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    catch: () => new Unauthorized({ message: "Could not verify credentials" }),
  })

export const verifySecret = Effect.fn("Auth.verifySecret")(function* (
  supplied: string,
  expected: string,
) {
  const actualBytes = new Uint8Array(yield* digest(supplied))
  const expectedBytes = new Uint8Array(yield* digest(expected))
  let difference = 0
  for (let index = 0; index < expectedBytes.length; index++)
    difference |= actualBytes[index]! ^ expectedBytes[index]!
  if (difference !== 0) return yield* new Unauthorized({ message: "Invalid credentials" })
})
