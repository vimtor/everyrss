import { redirect } from "next/navigation"
import { engine } from "../lib/engine.ts"

const links = ["/youtube/@3blue1brown", "/youtube/@3blue1brown/feed.json"]

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ url?: string | string[] }>
}) {
  const { url } = await searchParams
  // Feeds already handle /?url={link}; the page just forwards it, since it owns the root path.
  const path = typeof url === "string" ? await engine.locate(url).catch(() => null) : null
  if (path !== null) redirect(`/${path}`)

  return (
    <main>
      <h1>everyrss + Next.js</h1>
      <p>
        Feeds live under <code>/youtube/&#123;@handle or channel ID&#125;</code>, in RSS or JSON
        Feed.
      </p>
      <ul>
        {links.map((href) => (
          <li key={href}>
            <a href={href}>{href}</a>
          </li>
        ))}
      </ul>
    </main>
  )
}
