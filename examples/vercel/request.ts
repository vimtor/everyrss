import { feeds } from "./feeds.ts"

const path = process.argv[2] ?? "/youtube/@3blue1brown"
const url = new URL(path, "https://example.com")

let response = await feeds(new Request(url))

// Links redirect to their feed, such as /?url=https://www.youtube.com/@3blue1brown.
const location = response.headers.get("location")
if (location !== null) {
  process.stdout.write(`${response.status} ${location}\n`)
  response = await feeds(new Request(new URL(location, url)))
}

const body = await response.text()

process.stdout.write(`${response.status} ${response.headers.get("content-type")}\n`)
process.stdout.write(`${body.slice(0, 500)}\n`)

if (!response.ok) process.exit(1)
