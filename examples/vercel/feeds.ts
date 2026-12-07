import { Engine, Format, Server, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss({ lists: ["videos"] }),
    YouTube.hideShorts(),
    YouTube.hideLiveStreams(),
    Format.rss(),
    Format.json(),
  ],
})

/** Serves /youtube/{handle or channel ID}, in RSS or JSON Feed. */
export const feeds = Server.handler(engine)
