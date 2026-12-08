import { parseArgs } from "node:util"

const defaultServer = "https://everyrss.com"

const help = `Usage: everyrss <link> [options]

Print the feed for a YouTube channel or playlist, a Spotify show, an Apple Podcasts show or a Twitch
channel. Feeds come from everyrss.com, or from your own instance with --server or EVERYRSS_URL.

Options:
  --format <file>    rss.xml (default), feed.json, atom.xml, feed.md, calendar.ics or matter.xml
  --include <words>  Keep the items whose title or description has any of the words, like ai,math
  --exclude <words>  Drop the items whose title or description has any of the words
  --min <duration>   Keep the items at least this long, like 10m
  --max <duration>   Keep the items at most this long, like 1h
  --since <span>     Keep the items published within this span, like 12h, 7d or 2w
  --order <order>    newest (default) or oldest, for the oldest items the feed holds first
  --limit <n>        The first n items: the newest, or the oldest with --order oldest
  --server <url>     The everyrss server to ask. Default: EVERYRSS_URL, or ${defaultServer}
  -h, --help         Show this help
`

const filters = ["include", "exclude", "min", "max", "since", "order", "limit"] as const

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

interface Result {
  readonly output: string
  readonly code: number
}

// Links copied without their scheme, like youtube.com/@mkbhd, are fine too.
const withScheme = (input: string) => (/^https?:\/\//.test(input) ? input : `https://${input}`)

const fail = (message: string): Result => ({ output: `everyrss: ${message}\n`, code: 1 })

const fallbacks: Record<number, string> = {
  404: "Not found",
  429: "Too many requests",
  503: "The server is unavailable",
}

/** The server's message for a failed response: `{ "error" }` from JSON, otherwise the body's text. */
async function failure(response: Response, server: string): Promise<Result> {
  const body = (await response.text()).trim()
  let message = body
  if (response.headers.get("content-type")?.includes("json") === true) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (typeof parsed === "object" && parsed !== null && "error" in parsed)
        message = String(parsed.error)
    } catch {
      // Not JSON after all; show the text.
    }
  }
  if (message === "")
    message = fallbacks[response.status] ?? `${server} answered ${response.status}`
  const retry = Number(response.headers.get("retry-after"))
  if (response.status === 429 && retry > 0)
    message += ` (retry in ${retry} second${retry === 1 ? "" : "s"})`
  return fail(message)
}

const unreachable = (server: string, error: unknown) =>
  fail(
    `couldn't reach ${server} (${error instanceof Error ? error.message : String(error)}). Check your connection, or pass --server to use another everyrss server.`,
  )

/** Runs the CLI against an everyrss server; `bin.ts` prints the output and exits with the code. */
export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  fetch: Fetch = globalThis.fetch,
): Promise<Result> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        format: { type: "string", default: "rss.xml" },
        include: { type: "string" },
        exclude: { type: "string" },
        min: { type: "string" },
        max: { type: "string" },
        since: { type: "string" },
        order: { type: "string" },
        limit: { type: "string" },
        server: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    })
  } catch (error) {
    return fail(`${error instanceof Error ? error.message : String(error)}. Run everyrss --help.`)
  }
  const { values, positionals } = parsed
  if (values.help || positionals.length === 0) return { output: help, code: values.help ? 0 : 1 }
  if (positionals.length > 1) return fail(`give one link at a time, not ${positionals.length}`)
  const server = (values.server ?? env.EVERYRSS_URL ?? defaultServer).replace(/\/+$/, "")
  if (!URL.canParse(server)) return fail(`${server} is not a server URL`)

  const locate = `${server}/?url=${encodeURIComponent(withScheme(positionals[0] ?? ""))}`
  let found: Response
  try {
    // everyrss.com answers { path } to JSON clients; a server from createHandler() redirects.
    found = await fetch(locate, { headers: { accept: "application/json" }, redirect: "manual" })
  } catch (error) {
    return unreachable(server, error)
  }
  let feed: string
  const location = found.headers.get("location")
  if (found.status >= 300 && found.status < 400 && location !== null) {
    feed = new URL(location, locate).href.replace(/\/+$/, "")
  } else if (!found.ok) {
    return failure(found, server)
  } else {
    let path: unknown
    try {
      path = ((await found.json()) as { path?: unknown }).path
    } catch {
      path = undefined
    }
    if (typeof path !== "string") return fail(`${server} didn't answer with a feed`)
    feed = `${server}/${encodeURI(path)}`
  }

  const url = new URL(`${feed}/${encodeURIComponent(values.format)}`)
  for (const name of filters) {
    const value = values[name]
    if (value !== undefined) url.searchParams.set(name, value)
  }
  let response: Response
  try {
    response = await fetch(url.href)
  } catch (error) {
    return unreachable(server, error)
  }
  if (!response.ok) return failure(response, server)
  const body = await response.text()
  return { output: body.endsWith("\n") ? body : `${body}\n`, code: 0 }
}
