import { Engine, Format, Server, Spotify, Store, YouTube } from "everyrss"

const clientId = process.env.SPOTIFY_CLIENT_ID
const clientSecret = process.env.SPOTIFY_CLIENT_SECRET

export const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss({ lists: ["videos"] }),
    YouTube.hideShorts(),
    // Spotify shows work too when the app's credentials are set.
    ...(clientId && clientSecret ? [Spotify.api({ clientId, clientSecret })] : []),
    Format.rss(),
    Format.json(),
  ],
})

// Serves /youtube/@3blue1brown, its /feed.json and /spotify/{show ID} when Spotify is set up.
export const feeds = Server.handler(engine)
