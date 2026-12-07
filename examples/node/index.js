import { createServer } from "node:http"
import { Engine, Format, Server, Store, YouTube } from "everyrss"

// Store.sqlite keeps feeds between restarts when the installed everyrss has it.
const store = Store.sqlite?.("feeds.db") ?? Store.memory()

const engine = Engine.create({
  store,
  plugins: [
    YouTube.rss({ lists: ["videos"] }),
    YouTube.hideShorts(),
    YouTube.hideLiveStreams(),
    Format.rss(),
    Format.json(),
  ],
})

const feeds = Server.handler(engine)

const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "localhost"}`)
    const headers = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) value.forEach((one) => headers.append(name, one))
      else if (value !== undefined) headers.set(name, value)
    }
    // The handler answers GET and HEAD only, so the request body is never read.
    const request = new Request(url, { method: incoming.method, headers })
    const response = await feeds(request)
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    outgoing.end(Buffer.from(await response.arrayBuffer()))
  } catch (error) {
    console.error(error)
    outgoing.writeHead(500, { "content-type": "text/plain; charset=utf-8" })
    outgoing.end("Internal server error")
  }
})

const port = Number(process.env.PORT ?? 3000)
server.listen(port, () => {
  console.log(`Feeds on http://localhost:${port}/youtube/@3blue1brown`)
})
