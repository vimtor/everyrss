import { feeds } from "./feeds.ts"

const path = process.argv[2] ?? "/youtube/@3blue1brown"

const response = await feeds(new Request(`https://example.com${path}`))
const body = await response.text()

process.stdout.write(`${response.status} ${response.headers.get("content-type")}\n`)
process.stdout.write(`${body.slice(0, 500)}\n`)

if (!response.ok) process.exit(1)
