import { feeds } from "../feeds.ts"

// Vercel rewrites every path here, so the handler sees the feed's own address.
export default { fetch: feeds }
