import { Effect, Schema, Semaphore } from "effect"
import { InvalidInput, UpstreamError } from "@feedbrew/core"
import type { PluginContext } from "@feedbrew/core"
import { spotifyError } from "./spotify-shared.ts"

const Options = Schema.Struct({
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^\S+$/)),
  clientSecret: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^\S+$/)),
  market: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/))),
  revision: Schema.optionalKey(Schema.String),
})
export type SpotifyOptions = typeof Options.Type

const Token = Schema.fromJsonString(
  Schema.Struct({
    access_token: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^[\x21-\x7E]+$/)),
    token_type: Schema.String.check(Schema.isPattern(/^Bearer$/i)),
    expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
  }),
)

export function spotifyClient(options: SpotifyOptions) {
  const decoded = Schema.decodeOption(Options)(options)
  if (decoded._tag === "None")
    throw new InvalidInput({
      message: "Spotify requires nonempty client credentials and a two-letter uppercase market",
    })
  const { clientId, clientSecret, market = "US", revision = "1" } = decoded.value
  const sessions = new WeakMap<
    PluginContext["http"],
    {
      lock: Semaphore.Semaphore
      token: { value: string; expiresAt: number } | undefined
    }
  >()
  const token = Effect.fn("spotify.token")(function* (context: PluginContext, rejected?: string) {
    let session = sessions.get(context.http)
    if (!session) {
      session = { lock: Semaphore.makeUnsafe(1), token: undefined }
      sessions.set(context.http, session)
    }
    const current = session
    return yield* current.lock.withPermit(
      Effect.gen(function* () {
        const now = yield* context.now
        if (current.token && current.token.value !== rejected && current.token.expiresAt > now)
          return current.token.value
        current.token = undefined
        if (!context.http.post)
          return yield* new UpstreamError({
            message: "Spotify requires an HTTP adapter with POST support",
          })
        const response = yield* context.http.post(
          "https://accounts.spotify.com/api/token",
          "grant_type=client_credentials",
          {
            authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`,
            "content-type": "application/x-www-form-urlencoded",
          },
        )
        if (response.status !== 200) {
          if (response.status === 400)
            return yield* new UpstreamError({ message: "Spotify rejected the client credentials" })
          return yield* spotifyError(response, yield* context.now)
        }
        const result = yield* Schema.decodeEffect(Token)(response.text).pipe(
          Effect.mapError(
            () =>
              new UpstreamError({ message: "Spotify returned an invalid access token response" }),
          ),
        )
        const lifetime = result.expires_in * 1000
        current.token = {
          value: result.access_token,
          expiresAt: now + lifetime - Math.min(30_000, lifetime / 10),
        }
        return current.token.value
      }),
    )
  })
  const get = Effect.fn("spotify.get")(function* <A>(
    path: string,
    schema: Schema.Codec<A>,
    context: PluginContext,
  ) {
    const url = `https://api.spotify.com/v1/${path}${path.includes("?") ? "&" : "?"}market=${market}`
    let access = yield* token(context)
    let response = yield* context.http.get(url, { authorization: `Bearer ${access}` })
    if (response.status === 401) {
      access = yield* token(context, access)
      response = yield* context.http.get(url, { authorization: `Bearer ${access}` })
    }
    if (response.status !== 200) return yield* spotifyError(response, yield* context.now)
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "Spotify returned invalid catalog data" }),
      ),
    )
  })
  return { get, revision: `${revision}:${market}` }
}
