import { Engine, Format, Server, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [YouTube.rss({ lists: ["videos"] }), YouTube.hideShorts(), Format.rss(), Format.json()],
})

// /youtube/@3blue1brown, /youtube/@3blue1brown/feed.json
Deno.serve(Server.handler(engine))
