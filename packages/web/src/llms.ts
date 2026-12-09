import { docsMarkdown } from "./docs.ts"

const site = "https://everyrss.com"
const channel = `${site}/youtube/3blue1brown`

/** `/llms.txt`, as llmstxt.org describes: what everyrss is, and links to read more. */
export const llms = `# everyrss

> everyrss turns YouTube channels and playlists, Spotify shows, Apple Podcasts and Twitch channels into RSS, Atom, JSON Feed, Markdown and iCalendar feeds. everyrss.com is a free public instance, with no accounts or keys: put a link after everyrss.com/ and read the feed. The everyrss npm package builds the same feeds in your own app, with plugins for other sources.

Feed addresses are \`${site}/{provider}/{ref}\`, with a format file after them for anything but RSS, such as \`${channel}/feed.md\`. Feeds list a source's latest 50 items, newest first, and link to the original; everyrss hosts no media. When a source suddenly adds dozens of items, such as a podcast's back catalog uploaded again, they appear a few a day, newest first.

## Docs

- [SDK docs](${site}/docs.md): the everyrss package: engine, providers, steps, AI filters and transforms, formats, stores, plugins, the CLI and the MCP server
- [Full docs](${site}/llms-full.txt): the same docs, for reading in one go
- [Changelog](${site}/changelog.md): what changed in each release

## Feeds

- [YouTube channel](${channel}): \`/youtube/{handle or channel ID}\`, a channel's long-form videos
- [YouTube playlist](${site}/youtube/PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab): \`/youtube/{playlist ID}\`, a playlist's videos
- [Spotify show](${site}/spotify/2IqXAVFR4e0Bmyjsdc8QzF): \`/spotify/{show ID}\`, a show's latest episodes
- [Apple Podcasts show](${site}/apple/1502871393): \`/apple/{show ID}\`, a podcast's latest episodes, with their audio
- [Twitch channel](${site}/twitch/twitchdev): \`/twitch/{login}\`, a streamer's past broadcasts
- [Any link](${site}/?url=https://www.youtube.com/@3blue1brown): \`/?url={link}\` or \`/{link}\` redirects a YouTube, Spotify, Apple Podcasts or Twitch link to its feed

## Formats

- [rss.xml](${channel}/rss.xml): RSS 2.0, the default, with durations, enclosures, artwork and chapters for podcast apps
- [feed.json](${channel}/feed.json): JSON Feed 1.1, with each item's kind, duration and chapters under \`_everyrss\`
- [feed.md](${channel}/feed.md): Markdown for LLMs and agents, with HTML stripped
- [atom.xml](${channel}/atom.xml): Atom 1.0
- [calendar.ics](${channel}/calendar.ics): iCalendar, one event per item
- [matter.xml](${channel}/matter.xml): RSS for the Matter read-later app

## Filters

- [?include=math,ai](${channel}/feed.md?include=math,ai): keeps the items whose title or description mentions any of the words; \`?exclude=\` drops them
- [?min=10m](${channel}/feed.md?min=10m): keeps the items at least this long; \`?max=1h30m\` at most this long
- [?since=7d](${channel}/feed.md?since=7d): keeps the items published within a span, such as 12h, 7d or 2w
- [?order=oldest](${channel}/feed.md?order=oldest&limit=10): the oldest items the feed holds first; with \`?limit=10\`, the oldest 10
- [?limit=10](${channel}/feed.md?limit=10): the first 10 items

## MCP

- [MCP server](${site}/mcp): a remote MCP server over streamable HTTP, with \`find_feed\` (a link's feed path and URLs) and \`read_feed\` (a feed's items as compact JSON, with the same filters)

## Source

- [GitHub](https://github.com/vimtor/everyrss): the package, everyrss.com's code and examples
- [npm](https://www.npmjs.com/package/everyrss): \`npm install everyrss\`, or \`npx everyrss <link>\` to print a feed
`

/** `/llms-full.txt`: the docs in full. */
export const llmsFull = docsMarkdown
