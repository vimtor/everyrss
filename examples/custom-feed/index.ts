import { Hono } from "hono"
import { createEngine, defineFeed } from "everyrss"
import { json, rss } from "everyrss/formats"
import { filter } from "everyrss/plugin"
import { createHandler } from "everyrss/server"
import { memoryStore } from "everyrss/store"
import { hideShorts, youtubeRSS } from "everyrss/youtube"

const engine = createEngine({
  store: memoryStore(),
  plugins: [
    youtubeRSS({ lists: ["videos"] }),
    hideShorts(),
    defineFeed({
      id: "science",
      title: "Science",
      description: "Veritasium, 3Blue1Brown and Kurzgesagt in one feed",
      sources: [
        "youtube/@veritasium",
        "youtube/@3blue1brown",
        "https://www.youtube.com/@kurzgesagt",
      ],
      // Steps for this feed only, after each channel's own.
      steps: [filter((item) => !/\b(live|premiere)\b/i.test(item.title))],
      limit: 30,
    }),
    rss(),
    json(),
  ],
})

// Serves /feeds/science, /feeds/science/feed.json and any channel, such as /youtube/@veritasium.
const feeds = createHandler(engine)

const app = new Hono()
app.get("/", (c) =>
  c.text("Subscribe to /feeds/science, or /feeds/science/feed.json for JSON Feed."),
)
app.all("*", (c) => feeds(c.req.raw))

export default app
