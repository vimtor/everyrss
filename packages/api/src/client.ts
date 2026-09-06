import { Effect } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http"
import { HttpApiClient } from "effect/unstable/httpapi"
import { Api } from "./contract.ts"

export const createClient = (baseUrl: string, headers: Readonly<Record<string, string>> = {}) =>
  HttpApiClient.make(Api, {
    baseUrl,
    transformClient: (client) =>
      client.pipe(HttpClient.mapRequest(HttpClientRequest.setHeaders(headers))),
  }).pipe(Effect.provide(FetchHttpClient.layer))
export { Api } from "./contract.ts"
