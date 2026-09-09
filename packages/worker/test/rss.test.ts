import { expect, test } from "bun:test"
import { rss as defaultRss } from "@myfeed/plugin/rss"
import { rss } from "../src/rss.ts"

test("Lourlo experiment changes only RSS build date, preserving input and future updates", () => {
  const renderer = rss().renderers[0]!
  const original = defaultRss().renderers[0]!
  const document = {
    id: "ztanLF8Y6Dyavg7JNTd4c",
    title: "Lourlo",
    description: "Videos",
    link: "https://www.youtube.com/channel/UCz3uWH8eKehCIysjIbkdAeg",
    items: [
      {
        id: "video",
        sourceId: "ztanLF8Y6Dyavg7JNTd4c",
        upstreamKey: "youtube:video",
        title: "Video",
        description: "Description",
        author: "Lourlo",
        url: "https://www.youtube.com/watch?v=video",
        publishedAt: 1788541225000,
        updatedAt: 1788596218000,
        metadata: {},
      },
    ],
  }
  const self = `https://myfeed.test/f/${document.id}/rss.xml`
  const snapshot = structuredClone(document)
  const before = original.render(document, self)
  const after = renderer.render(document, self)
  expect(after).toBe(
    before.replace(
      "<lastBuildDate>Sat, 05 Sep 2026 08:16:58 GMT</lastBuildDate>",
      "<lastBuildDate>Wed, 09 Sep 2026 08:32:52 GMT</lastBuildDate>",
    ),
  )
  expect(after).not.toBe(before)
  expect(renderer.render(document, self)).toBe(after)
  expect(document).toEqual(snapshot)
  expect(renderer.revision).not.toBe(original.revision)
  for (const id of ["ecore", "youtube"]) {
    const other = { ...document, id }
    expect(renderer.render(other, self)).toBe(original.render(other, self))
  }
  const newer = {
    ...document,
    items: document.items.map((item) => ({ ...item, updatedAt: 1789027200000 })),
  }
  expect(renderer.render(newer, self)).toBe(original.render(newer, self))
  const empty = { ...document, items: [] }
  expect(renderer.render(empty, self)).toBe(original.render(empty, self))
})
