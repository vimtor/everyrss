import type { ReactNode } from "react"
import "./globals.css"

export const metadata = {
  title: "everyrss + Next.js",
  description: "YouTube and Spotify feeds served by an everyrss engine",
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
