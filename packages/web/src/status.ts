import { DateTime } from "effect"
import type { Status, StatusSource } from "./hosting.ts"

const esc = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim()

const group = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms))
const clock = (ms: number) => `${iso(ms).slice(0, 16).replace("T", " ")} utc`

function age(ms: number | null, now: number) {
  if (ms === null) return "never"
  const minutes = Math.floor((now - ms) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

const plural = (count: number, word: string) => `${group(count)} ${word}${count === 1 ? "" : "s"}`

function entry(source: StatusSource, now: number, failing: boolean) {
  const details = failing
    ? `${plural(source.failures, "failure")} · last refreshed ${age(source.refreshedAt, now)}`
    : `last refreshed ${age(source.refreshedAt, now)}`
  const error =
    source.lastError === null ? "" : `\n  ${esc(oneLine(source.lastError).slice(0, 200))}`
  return `${esc(source.provider)}/${esc(source.key)}  ${esc(oneLine(source.name))}\n  ${details}${error}`
}

const list = (sources: readonly StatusSource[], now: number, failing: boolean) =>
  sources.length === 0
    ? `<pre class="dim">none</pre>`
    : `<pre>${sources.map((source) => entry(source, now, failing)).join("\n\n")}</pre>`

/** The unlisted status page: plain text in the landing page's clothes. */
export function statusPage(status: Status) {
  const { now } = status
  const providers = status.sources.byProvider.length
    ? status.sources.byProvider
        .map(({ provider, count }) => `${esc(provider).padEnd(8)} ${group(count)}`)
        .join("\n")
    : "none"
  const last = status.refresh.last
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>everyrss status</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link
      rel="preload"
      href="/fonts/OpenMono-Regular.woff2"
      as="font"
      type="font/woff2"
      crossorigin
    />
    <style>
      @font-face {
        font-family: "OpenMono";
        src: url(/fonts/OpenMono-Regular.woff2) format("woff2");
        font-weight: 400;
        font-display: swap;
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
      }
      body {
        font-family: "OpenMono", ui-monospace, "SF Mono", Menlo, monospace;
        font-size: 17px;
        line-height: 1.6;
        -webkit-font-smoothing: antialiased;
        -webkit-text-size-adjust: 100%;
        text-size-adjust: 100%;
        background: #fff;
        color: #111;
        padding: 9vh 7vw;
        max-width: 900px;
      }
      ::selection {
        background: #ff6a00;
        color: #fff;
      }
      pre {
        margin: 0;
        font: inherit;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .dim {
        color: #9a9a9a;
      }
      .title {
        font-weight: 700;
      }
      section {
        margin: 40px 0 0;
      }
      section pre + pre {
        margin-top: 6px;
      }
      @media (max-width: 520px) {
        body {
          font-size: 16px;
          padding: 7vh 6vw;
        }
      }
    </style>
  </head>
  <body>
    <pre><span class="title">everyrss status</span>

unlisted, not indexed. rebuilt at most once a minute from the live database.</pre>

    <section>
      <pre class="dim">sources</pre>
      <pre>${group(status.sources.total)} total · ${group(status.sources.blocked)} taken down
${providers}</pre>
    </section>

    <section>
      <pre class="dim">refresh</pre>
      <pre>last       ${last === null ? "never" : `${age(last, now)} (${clock(last)})`}
last hour  ${plural(status.refresh.lastHour, "source")}
last day   ${plural(status.refresh.lastDay, "source")}</pre>
      <pre class="dim">the cron runs every minute and refreshes each feed about once an hour.</pre>
    </section>

    <section>
      <pre class="dim">failing  ${group(status.sources.failing)}</pre>
      ${list(status.failing, now, true)}
    </section>

    <section>
      <pre class="dim">stale  ${group(status.sources.stale)} · not refreshed in 2 hours</pre>
      ${list(status.stale, now, false)}
    </section>

    <section>
      <pre class="dim">generated ${clock(now)}</pre>
    </section>
  </body>
</html>
`
}

const sourceJSON = (source: StatusSource) => ({
  provider: source.provider,
  key: source.key,
  name: source.name,
  refreshedAt: source.refreshedAt === null ? null : iso(source.refreshedAt),
  failures: source.failures,
  lastError: source.lastError,
})

/** The same numbers as `statusPage()`, for anything that would rather read JSON. */
export function statusJSON(status: Status) {
  return JSON.stringify({
    generatedAt: iso(status.now),
    sources: {
      total: status.sources.total,
      blocked: status.sources.blocked,
      stale: status.sources.stale,
      failing: status.sources.failing,
      byProvider: status.sources.byProvider,
    },
    refresh: {
      last: status.refresh.last === null ? null : iso(status.refresh.last),
      lastHour: status.refresh.lastHour,
      lastDay: status.refresh.lastDay,
    },
    stale: status.stale.map(sourceJSON),
    failing: status.failing.map(sourceJSON),
  })
}
