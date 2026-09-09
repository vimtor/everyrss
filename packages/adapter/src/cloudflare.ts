import { createFeedBrew } from "feedbrew"
import type { FeedBrewOptions } from "feedbrew"

/** Owns a runtime per invocation; persistence and cross-request coordination live in storage. */
export function toCloudflare<Env>(configure: (env: Env) => FeedBrewOptions) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const feed = createFeedBrew(configure(env))
      try {
        return await feed.handler(request)
      } finally {
        await feed.dispose()
      }
    },
  }
}
