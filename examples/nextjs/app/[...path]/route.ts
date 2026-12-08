import { feeds } from "../../lib/engine.ts"

// Feeds fetch upstream and render per request, so don't prerender them at build time.
export const dynamic = "force-dynamic"

export const GET = (request: Request) => feeds(request)
