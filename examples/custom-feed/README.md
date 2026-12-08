# Custom feed

One feed made of three YouTube channels, served with [Hono](https://hono.dev).

```sh
bun install
bun start   # http://localhost:3000/feeds/science
```

`Feed.define()` lists the channels and adds a step of its own. `Server.handler()` serves it, plus
every channel on its own, as RSS or JSON Feed. Feeds refresh when they're read and more than 15
minutes old.

To run it somewhere else, keep `app`: it's a Fetch handler, so Cloudflare Workers, Deno and Node
(with `@hono/node-server`) all work. Swap `Store.memory()` for `Store.sqlite()`, or
`Store.d1()` on Workers, to keep feeds between restarts.
