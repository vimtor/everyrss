import { Hono } from "hono"
import { Engine, Feed, Format, Server, Step, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss({ lists: ["videos"] }),
    YouTube.hideShorts(),
    Feed.define({
      id: "science",
      title: "Science",
      description: "Veritasium, 3Blue1Brown and Kurzgesagt in one feed",
      sources: [
        "youtube/@veritasium",
        "youtube/@3blue1brown",
        "https://www.youtube.com/@kurzgesagt",
      ],
      // Steps for this feed only, after each channel's own.
      steps: [Step.filter((item) => !/\b(live|premiere)\b/i.test(item.title))],
      limit: 30,
    }),
    Format.rss(),
    Format.json(),
  ],
})

// Serves /feeds/science, /feeds/science/feed.json and any channel, such as /youtube/@veritasium.
const feeds = Server.handler(engine)

const app = new Hono()
app.get("/", (c) =>
  c.text("Subscribe to /feeds/science, or /feeds/science/feed.json for JSON Feed."),
)
app.all("*", (c) => feeds(c.req.raw))

export default app
