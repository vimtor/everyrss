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

/** How many of each troubled list the page shows; /status.json has a pageful. */
const shown = 5

/** A refresh this recent means the cron is running. */
const onAirWithin = 5 * 60_000

function entry(source: StatusSource, now: number, failing: boolean) {
  const refreshed =
    source.refreshedAt === null ? "never refreshed" : `refreshed ${age(source.refreshedAt, now)}`
  const details = failing ? `${plural(source.failures, "failure")} · ${refreshed}` : refreshed
  const error =
    source.lastError === null ? "" : `\n  ${esc(oneLine(source.lastError).slice(0, 80))}`
  return `${esc(source.provider)}/${esc(source.key)}  ${esc(oneLine(source.name))}
<span class="dim">  ${details}${error}</span>`
}

function list(sources: readonly StatusSource[], total: number, now: number, failing: boolean) {
  if (sources.length === 0) return `<pre class="dim">none</pre>`
  const rest = total - Math.min(shown, sources.length)
  const more = rest > 0 ? `\n\n<span class="dim">and ${group(rest)} more</span>` : ""
  return `<pre>${sources
    .slice(0, shown)
    .map((source) => entry(source, now, failing))
    .join("\n\n")}${more}</pre>`
}

const levels = "▁▂▃▄▅▆▇█"

/** One block per slot, as tall as its share of the busiest one; a faint dot when it's empty. The
 * newest slot blinks like the logo's waves, and busy slots climb to their height on load. */
function spark(counts: readonly number[]) {
  const max = Math.max(0, ...counts)
  return counts
    .map((count, index) => {
      const now = index === counts.length - 1 ? " now" : ""
      if (count === 0) return `<span class="faint${now}">·</span>`
      const level = Math.min(levels.length, Math.ceil((count / max) * levels.length)) - 1
      return `<span class="on rise${now}" data-level="${level}">${levels[level]}</span>`
    })
    .join("")
}

const barWidth = 20

/** A dotted bar for a share of the total, with at least one dot for anything at all. */
function bar(count: number, total: number) {
  const filled = count === 0 ? 0 : Math.max(1, Math.round((count / Math.max(total, 1)) * barWidth))
  return `<span class="fill"><span class="on">${"•".repeat(filled)}</span><span class="faint">${"·".repeat(barWidth - filled)}</span></span>`
}

const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0)

/** The unlisted status page: plain text in the landing page's clothes. */
export function statusPage(status: Status) {
  const { now } = status
  const { byProvider } = status.sources
  const providerTotal = sum(byProvider.map(({ count }) => count))
  const digits = Math.max(1, ...byProvider.map(({ count }) => group(count).length))
  const providers = byProvider.length
    ? byProvider
        .map(
          ({ provider, count }) =>
            `${esc(provider.padEnd(8))} ${bar(count, providerTotal)}  ${group(count).padStart(digits)}`,
        )
        .join("\n")
    : `<span class="dim">none</span>`
  const last = status.refresh.last
  const onAir = last !== null && now - last < onAirWithin
  const signal = onAir ? `<span class="live">•</span> on air` : `<span class="dim">•</span> off air`
  const recent = status.refresh.byTwoMinutes
  const added = status.sources.addedByHour
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <!-- Links open in a new tab, except the way home. -->
    <base target="_blank" />
    <meta name="description" content="How everyrss.com's feeds are doing: sources, refreshes and failures." />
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
      @font-face {
        font-family: "OpenMono";
        src: url(/fonts/OpenMono-Bold.woff2) format("woff2");
        font-weight: 700;
        font-display: swap;
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
      }
      :root {
        --fg: #111;
        --dim: #9a9a9a;
        --faint: #c8c8c8;
        --accent: #f26b00;
      }
      body {
        font-family: "OpenMono", ui-monospace, "SF Mono", Menlo, monospace;
        font-size: 17px;
        line-height: 1.6;
        -webkit-font-smoothing: antialiased;
        -webkit-text-size-adjust: 100%;
        text-size-adjust: 100%;
        background: #fff;
        color: var(--fg);
        padding: 9vh 7vw;
        max-width: 900px;
      }
      a {
        color: inherit;
        text-underline-offset: 4px;
        text-decoration-thickness: 1px;
        text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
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
        color: var(--dim);
      }
      .faint {
        color: var(--faint);
      }
      .on {
        color: var(--accent);
      }
      section {
        margin: 40px 0 0;
      }
      section pre + pre {
        margin-top: 6px;
      }
      .chart {
        line-height: 1.3;
        white-space: pre;
        overflow-wrap: normal;
      }
      /* The newest slot blinks with the logo's waves: on, then dark, no easing. */
      .now {
        animation: now 2.4s steps(1, end) infinite;
      }
      @keyframes now {
        36% {
          opacity: 0.15;
        }
        70% {
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .now {
          animation: none;
        }
      }
      /* On air: the dot breathes, slowly. */
      .live {
        color: var(--accent);
        animation: live 2.4s ease-in-out infinite;
      }
      @keyframes live {
        50% {
          opacity: 0.2;
        }
      }
      @media (max-width: 520px) {
        body {
          font-size: 16px;
          padding: 7vh 6vw;
        }
        .chart {
          font-size: 14px;
        }
      }

      .home {
        text-decoration: none;
      }
      .logo {
        color: var(--accent);
      }
      .title {
        font-weight: 700;
      }
      /* The waves light up one after another, then go dark together. No easing: they switch. */
      .wave {
        opacity: 0.15;
        animation: 2.4s steps(1, end) infinite;
      }
      .wave:nth-child(1) {
        animation-name: wave-1;
      }
      .wave:nth-child(2) {
        animation-name: wave-2;
      }
      .wave:nth-child(3) {
        animation-name: wave-3;
      }
      @keyframes wave-1 {
        0% {
          opacity: 0.15;
        }
        12% {
          opacity: 1;
        }
        70% {
          opacity: 0.15;
        }
      }
      @keyframes wave-2 {
        0% {
          opacity: 0.15;
        }
        24% {
          opacity: 1;
        }
        70% {
          opacity: 0.15;
        }
      }
      @keyframes wave-3 {
        0% {
          opacity: 0.15;
        }
        36% {
          opacity: 1;
        }
        70% {
          opacity: 0.15;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .wave,
        .live {
          animation: none;
          opacity: 1;
        }
      }
    </style>
  </head>
  <body>
    <pre><a class="home" href="/" target="_self"><span class="logo">•<span class="wave">)</span><span class="wave">)</span><span class="wave">)</span></span> <span class="title">everyrss</span></a> <span class="dim">/status</span></pre>

    <section>
      <pre>${signal}  <span class="dim">last refresh ${last === null ? "never" : `${age(last, now)}, ${clock(last)}`}</span></pre>
    </section>

    <section>
      <pre><span class="dim">refreshed, last hour</span>  ${group(status.refresh.lastHour)}</pre>
      <pre class="chart">${spark(recent)}</pre>
    </section>

    <section>
      <pre><span class="dim">new feeds, last day</span>  ${group(sum(added))}</pre>
      <pre class="chart">${spark(added)}</pre>
    </section>

    <section>
      <pre class="dim">sources  ${group(status.sources.total)} · ${group(status.sources.blocked)} taken down</pre>
      <pre class="chart">${providers}</pre>
    </section>

    <section>
      <pre class="dim">failing  ${group(status.sources.failing)} · stale  ${group(status.sources.stale)}</pre>
      ${status.sources.failing > 0 ? list(status.failing, status.sources.failing, now, true) : ""}
      ${status.sources.stale > 0 ? list(status.stale, status.sources.stale, now, false) : ""}
    </section>
    <script>
      // Charts draw themselves once: blocks climb to their height, bars fill dot by dot.
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const levels = "${levels}"
        document.querySelectorAll(".chart").forEach((chart) => {
          chart.querySelectorAll(".rise").forEach((cell, index) => {
            const top = Number(cell.dataset.level)
            cell.textContent = levels[0]
            for (let step = 1; step <= top; step++)
              setTimeout(() => (cell.textContent = levels[step]), index * 25 + step * 60)
          })
          chart.querySelectorAll(".fill").forEach((fill) => {
            const [on, off] = fill.children
            const filled = on.textContent.length
            const width = filled + off.textContent.length
            on.textContent = ""
            off.textContent = "·".repeat(width)
            for (let dot = 1; dot <= filled; dot++)
              setTimeout(() => {
                on.textContent = "•".repeat(dot)
                off.textContent = "·".repeat(width - dot)
              }, dot * 45)
          })
        })
      }
    </script>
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
      addedByHour: status.sources.addedByHour,
    },
    refresh: {
      last: status.refresh.last === null ? null : iso(status.refresh.last),
      lastHour: status.refresh.lastHour,
      lastDay: status.refresh.lastDay,
      byTwoMinutes: status.refresh.byTwoMinutes,
    },
    stale: status.stale.map(sourceJSON),
    failing: status.failing.map(sourceJSON),
  })
}
