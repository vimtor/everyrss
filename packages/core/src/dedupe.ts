import { Effect } from "effect"
import { InvalidInput } from "./errors.ts"
import type { Plugin } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

export interface DedupeOptions {
  /** Milliseconds two items' publish dates can differ and still count as one. Default: 3 days. */
  readonly window?: number
  /** Provider ids to keep an item from when several have it, most preferred first. */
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
  "official lyric video",
  "music video",
  "lyric video",
  "video",
  "audio",
  "lyrics",
  "visualizer",
  "hd",
  "hd video",
  "4k",
  "4k video",
])

const separators = /\s*[|•·–—]\s*|\s+-\s+/
const brackets =
  /\s*[([{]\s*(?:official\s+)?(?:music\s+)?(?:(?:lyric|visualizer|hd|4k)\s+)*(?:video|audio|lyrics?|visualizer|hd|4k)\s*[)\]}]/gi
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
    return `${parsed.host.replace(/^www\./, "").toLowerCase()}${path}${query === "" ? "" : `?${query}`}`
  } catch {
    return url.trim().toLowerCase()
  }
}

/** Enclosures in `metadata`, as URLs or objects with one, such as an RSS item's enclosures. */
const enclosureKeys = (item: Item): readonly string[] => {
  const urls = (value: unknown): readonly string[] => {
    if (typeof value === "string") return [value]
    if (Array.isArray(value)) return value.flatMap(urls)
    if (typeof value === "object" && value !== null) {
      const url = (value as { readonly url?: unknown }).url
      if (typeof url === "string") return [url]
    }
    return []
  }
  return urls(item.metadata.enclosure)
    .map(linkKey)
    .filter((key) => key !== "")
}

/** What counts when comparing two items, computed once per item. */
interface Fingerprint {
  readonly link: string
  readonly enclosures: readonly string[]
  readonly title: string
  readonly publishedAt: number
}

/** An item's fingerprint, where it is in the feed and how preferred its provider is. */
interface Copy {
  readonly index: number
  readonly fingerprint: Fingerprint
  readonly rank: number
}

const fingerprint = (item: Item): Fingerprint => ({
  link: linkKey(item.url),
  enclosures: enclosureKeys(item),
  title: titleKey(item.title),
  publishedAt: item.publishedAt,
})

const providerOf = (item: Item) => {
  const colon = item.key.indexOf(":")
  return colon < 0 ? "" : item.key.slice(0, colon)
}

/**
 * Drops items that are the same one from another source, such as a podcast episode published on
 * YouTube and Spotify: identical links or enclosures, or identical titles published within
 * `window` (3 days by default). Keeps the earliest published copy, unless `prefer` names a
 * provider. It's a feed step, so it runs on a custom feed's merged items.
 */
export const dedupe = (options: DedupeOptions = {}): Plugin => {
  const window = options.window ?? 3 * day
  if (!Number.isFinite(window) || window < 0)
    throw new InvalidInput({ message: "dedupe() needs a window of 0 or more milliseconds" })
  const prefer = options.prefer ?? []
  const rank = (item: Item) => {
    const index = prefer.indexOf(providerOf(item))
    return index < 0 ? prefer.length : index
  }
  /** The same link or enclosure always means the same item. */
  const sameLink = (a: Fingerprint, b: Fingerprint) =>
    (a.link !== "" && a.link === b.link) || a.enclosures.some((key) => b.enclosures.includes(key))
  /** The same title means the same item only if it was published around the same time, against the
   * group's first copy, so a show that titles every episode alike doesn't collapse into one. */
  const sameTitle = (a: Fingerprint, b: Fingerprint) =>
    a.title !== "" && a.title === b.title && Math.abs(a.publishedAt - b.publishedAt) <= window
  return {
    id: "dedupe",
    feedSteps: [
      {
        id: "dedupe",
        apply: (items) =>
          Effect.sync(() => {
            const copies: Copy[] = items.map((item, index) => ({
              index,
              fingerprint: fingerprint(item),
              rank: rank(item),
            }))
            /** A copy beats another when its provider is preferred, then when it was published first. */
            const beats = (a: Copy, b: Copy) =>
              a.rank < b.rank ||
              (a.rank === b.rank && a.fingerprint.publishedAt < b.fingerprint.publishedAt)
            // Copies of one item: the copy they were first recognised by, every copy seen for
            // it, and the copy to keep.
            const groups: { representative: Fingerprint; members: Fingerprint[]; winner: Copy }[] =
              []
            for (const copy of copies) {
              const matched = groups.filter(
                (group) =>
                  sameTitle(group.representative, copy.fingerprint) ||
                  group.members.some((member) => sameLink(member, copy.fingerprint)),
              )
              const [group, ...bridged] = matched
              if (group === undefined) {
                groups.push({
                  representative: copy.fingerprint,
                  members: [copy.fingerprint],
                  winner: copy,
                })
                continue
              }
              // A copy that is like several groups puts them together.
              for (const other of bridged) {
                group.members.push(...other.members)
                groups.splice(groups.indexOf(other), 1)
                if (beats(other.winner, group.winner)) group.winner = other.winner
              }
              group.members.push(copy.fingerprint)
              if (beats(copy, group.winner)) group.winner = copy
            }
            const kept = new Set(groups.map((group) => group.winner.index))
            return items.filter((_, index) => kept.has(index))
          }),
      },
    ],
  }
}
