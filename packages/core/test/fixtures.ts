import { Effect } from "effect"
import type { Http, HttpReply } from "../src/http.ts"
import type { Item } from "../src/schema.ts"

export type Route = (
  url: URL,
  request: { method: string; body?: string; headers: Record<string, string> },
) => HttpReply | undefined

export const reply = (
  text: string,
  status = 200,
  headers: Record<string, string> = {},
): HttpReply => ({
  status,
  url: "",
  headers,
  text,
})

/** HTTP that answers from routes and records every request. */
export function fakeHttp(route: Route) {
  const requests: string[] = []
  const answer = (url: string, method: string, headers: Record<string, string>, body?: string) =>
    Effect.sync(() => {
      requests.push(`${method} ${url}`)
      const request = body === undefined ? { method, headers } : { method, headers, body }
      return route(new URL(url), request) ?? reply("", 404)
    })
  const http: Http = {
    get: (url, headers = {}) => answer(url, "GET", { ...headers }),
    post: (url, body, headers = {}) => answer(url, "POST", { ...headers }, body),
  }
  return { http, requests }
}

export const channelId = "UCYO_jab_esuFRV4b17AJtAw"

export const playlistId = "PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab"

export const channelPage = `<html><head>
<meta property="og:title" content="3Blue1Brown &amp; Friends">
<meta property="og:image" content="https://yt3.example/logo.jpg">
<link rel="canonical" href="https://www.youtube.com/channel/${channelId}">
<script type="application/ld+json">{"@type":"Person","sameAs":["https://www.3blue1brown.com/","https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc","https://www.youtube.com/@3b1bclips","http://insecure.example/"]}</script>
</head></html>`

interface PlaylistEntry {
  readonly id: string
  readonly day: number
  readonly kind?: "short" | "live"
}

const entryUrl = ({ id, kind }: PlaylistEntry) =>
  kind === "short"
    ? `https://www.youtube.com/shorts/${id}`
    : kind === "live"
      ? `https://www.youtube.com/live/${id}`
      : `https://www.youtube.com/watch?v=${id}`

export const playlist = (
  entries: readonly PlaylistEntry[],
  title = "Videos",
) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>${title}</title>
  ${entries
    .map(
      (entry) => `<entry>
    <yt:videoId>${entry.id}</yt:videoId>
    <title>${entry.id} &amp; more</title>
    <link rel="alternate" href="${entryUrl(entry)}"/>
    <published>2026-11-${String(entry.day).padStart(2, "0")}T12:00:00+00:00</published>
    <author><name>3Blue1Brown</name></author>
    <media:group><media:description>First line\n\nSecond paragraph</media:description><media:thumbnail url="https://i.ytimg.com/vi/${entry.id}/hq.jpg"/></media:group>
  </entry>`,
    )
    .join("\n")}
</feed>`

export const playlistPage = (title: string) => `<html><head>
<meta property="og:title" content="${title}">
<meta property="og:url" content="http://www.youtube.com/playlist?list=${playlistId}">
<meta property="og:image" content="https://i9.ytimg.com/s_p/${playlistId}/landscape_sddefault.jpg?sig=abc&amp;rs=xyz">
</head></html>`

export const item = (key: string, publishedAt: number, extra: Partial<Item> = {}): Item => ({
  key,
  url: `https://example.com/${key}`,
  title: key,
  description: "",
  author: "Author",
  publishedAt,
  duration: null,
  image: null,
  kind: "video",
  metadata: {},
  ...extra,
})
