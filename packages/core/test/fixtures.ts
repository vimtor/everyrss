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

export const channelPage = `<html><head>
<meta property="og:title" content="3Blue1Brown &amp; Friends">
<meta property="og:image" content="https://yt3.example/logo.jpg">
<link rel="canonical" href="https://www.youtube.com/channel/${channelId}">
<script type="application/ld+json">{"@type":"Person","sameAs":["https://www.3blue1brown.com/","https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc","https://www.youtube.com/@3b1bclips","http://insecure.example/"]}</script>
</head></html>`

export const playlist = (entries: readonly { id: string; day: number }[]) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Videos</title>
  ${entries
    .map(
      ({ id, day }) => `<entry>
    <yt:videoId>${id}</yt:videoId>
    <title>${id} &amp; more</title>
    <published>2026-11-${String(day).padStart(2, "0")}T12:00:00+00:00</published>
    <author><name>3Blue1Brown</name></author>
    <media:group><media:description>First line\n\nSecond paragraph</media:description><media:thumbnail url="https://i.ytimg.com/vi/${id}/hq.jpg"/></media:group>
  </entry>`,
    )
    .join("\n")}
</feed>`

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
