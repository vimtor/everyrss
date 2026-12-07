import { Effect } from "effect"
import type { Plugin } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

export interface DedupeOptions {
  /** Milliseconds two items' publish dates can differ and still count as one. Default: 3 days. */
  readonly window?: number
  /** Provider ids to keep when an item comes from several, most preferred first. */
  readonly prefer?: readonly string[]
}

const day = 86_400_000

/** Suffixes that name the show or the format rather than the item, such as `Episode 4 | Podcast`. */
const suffixes = new Set([
  "podcast",
  "podcasts",
  "podcast episode",
  "episode",
  "episodes",
  "youtube",
  "spotify",
  "full episode",
  "official",
  "official video",
  "official audio",
  "official music video",
  "music video",
  "video",
  "audio",
  "lyrics",
  "hd",
  "4k",
])

const separators = /\s*[|•·–—]\s*|\s+-\s+/
const brackets =
  /\s*[([{]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyrics?|visualizer|hd|4k)\s*[)\]}]/gi
const trackers = new Set(["si", "feature", "t", "fbclid", "gclid", "mc_cid", "mc_eid"])

const plain = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

/** A title without case, accents, punctuation or a suffix such as `| Podcast`. */
const titleKey = (title: string) => {
  const parts = title.replace(brackets, "").split(separators)
  while (parts.length > 1 && suffixes.has(plain(parts[parts.length - 1] ?? ""))) parts.pop()
  return plain(parts.join(" "))
}

/** A link without its scheme, `www.`, tracking parameters or trailing slash. */
const linkKey = (url: string) => {
  if (url.trim() === "") return ""
  try {
    const parsed = new URL(url)
    parsed.hash = ""
    const search = new URLSearchParams()
    for (const [name, value] of parsed.searchParams) {
      const key = name.toLowerCase()
      if (!trackers.has(key) && !key.startsWith("utm_")) search.append(name, value)
    }
    const query = search.toString()
    const path = parsed.pathname.replace(/\/+$/, "")
    return `${parsed.hostname.replace(/^www\./, "").toLowerCase()}${path}${query === "" ? "" : `?${query}`}`
  } catch {
    return url.trim().toLowerCase()
  }
}

/** An enclosure in `metadata`, as a URL or an object with one. */
const enclosureKey = (item: Item) => {
  const value = item.metadata.enclosure
  if (typeof value === "string") return linkKey(value)
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const url = (value as { readonly url?: unknown }).url
    if (typeof url === "string") return linkKey(url)
  }
  return ""
}

const providerOf = (item: Item) => {
  const colon = item.key.indexOf(":")
  return colon < 0 ? "" : item.key.slice(0, colon)
}

/**
 * Drops items that are the same one from another source, such as a podcast episode published on
 * YouTube and Spotify: identical links or enclosures, or identical titles published within
 * `window` (3 days by default). Keeps the first item in the feed unless `prefer` names a provider.
 * It's a feed step, so it runs on a custom feed's merged items.
 */
export const dedupe = (options: DedupeOptions = {}): Plugin => {
  const window = options.window ?? 3 * day
  const prefer = options.prefer ?? []
  const rank = (item: Item) => {
    const index = prefer.indexOf(providerOf(item))
    return index < 0 ? prefer.length : index
  }
  const same = (a: Item, b: Item) => {
    for (const key of [linkKey(a.url), enclosureKey(a)]) {
      if (key === "") continue
      if (key === linkKey(b.url) || key === enclosureKey(b)) return true
    }
    const title = titleKey(a.title)
    return (
      title !== "" &&
      title === titleKey(b.title) &&
      Math.abs(a.publishedAt - b.publishedAt) <= window
    )
  }
  return {
    id: "dedupe",
    feedSteps: [
      {
        id: "dedupe",
        apply: (items) =>
          Effect.sync(() => {
            const kept: Item[] = []
            for (const item of items) {
              const index = kept.findIndex((entry) => same(entry, item))
              const current = kept[index]
              if (current === undefined) kept.push(item)
              else if (rank(item) < rank(current)) kept[index] = item
            }
            return kept
          }),
      },
    ],
  }
}
