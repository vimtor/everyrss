import { marked } from "marked"
import { Format } from "everyrss/effect"
import type { Feed, Item } from "everyrss/effect"
import markdown from "./changelog.md"
import { page } from "./docs.ts"

const site = "https://everyrss.com"

interface Release {
  readonly version: string
  readonly at: number
  readonly heading: string
  readonly notes: string
}

/** Each `## 0.8.0 · 2026-12-08 10:47 utc` heading starts a release, newest first. */
const releases: readonly Release[] = markdown
  .split(/^## /m)
  .slice(1)
  .map((section) => {
    const [heading = "", ...rest] = section.split("\n")
    const [version = "", date = ""] = heading.split(" · ")
    return {
      version,
      at: Date.parse(date.replace(" utc", "Z").replace(" ", "T")),
      heading,
      notes: rest.join("\n").trim(),
    }
  })

const [intro = ""] = markdown.split(/^## /m)

/** Notes as plain text for feeds: links keep their text, code loses its backticks. */
const plain = (notes: string) => notes.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replaceAll("`", "")

const items: readonly Item[] = releases.map((release) => ({
  key: `changelog:${release.version}`,
  url: `${site}/changelog#${release.version}`,
  title: `everyrss ${release.version}`,
  description: plain(release.notes),
  author: "everyrss",
  publishedAt: release.at,
  duration: null,
  image: null,
  kind: "release",
  metadata: {},
}))

const feed = (file: string): Feed.Document => ({
  title: "everyrss changelog",
  description: "What's new in everyrss and on everyrss.com.",
  link: `${site}/changelog`,
  image: null,
  items,
  sources: [],
  related: [],
  selfUrl: `${site}/${file}`,
  // Feeds date themselves by their newest item, so the newest release keeps them stable.
  now: items[0]?.publishedAt ?? 0,
})

const rss = Format.rss().formats?.[0]
const json = Format.json().formats?.[0]

/** The changelog as RSS (`changelog.xml`) or JSON Feed (`changelog.json`). */
export function changelogFeed(file: "changelog.xml" | "changelog.json") {
  const format = file === "changelog.xml" ? rss : json
  if (format === undefined) throw new Error(`no format for ${file}`)
  return { body: format.render(feed(file)), contentType: format.contentType }
}

const content =
  marked.parse(intro.replace(/^# .*\n/, ""), { async: false }) +
  `<p class="dim"><a href="/changelog.xml">/changelog.xml</a> <a href="/changelog.json">/changelog.json</a></p>\n` +
  releases
    .map((release) => {
      const [version, date = ""] = release.heading.split(" · ")
      return `<h2 id="${version}">${version} <span class="dim">${date}</span></h2>\n${marked.parse(release.notes, { async: false })}`
    })
    .join("\n")

/** The changelog's HTML, rendered once. */
export const changelogPage = page({
  name: "changelog",
  description: "What's new in the everyrss package and on everyrss.com.",
  alternates: [
    ["application/rss+xml", "/changelog.xml"],
    ["application/feed+json", "/changelog.json"],
    ["text/markdown", "/changelog.md"],
  ],
  content,
})

export const changelogMarkdown = markdown
