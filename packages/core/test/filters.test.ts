import { expect, test } from "bun:test"
import { Effect } from "effect"
import { InvalidInput } from "../src/errors.ts"
import { read } from "../src/filters.ts"
import type { Feed, Item } from "../src/schema.ts"
import { item } from "./fixtures.ts"

const feed = (...items: Item[]): Feed => ({
  title: "Feed",
  description: "",
  link: "https://example.com",
  image: null,
  items,
  sources: [],
  related: [],
  selfUrl: "https://example.com/rss.xml",
  now: 0,
})

const apply = async (search: string, input: Feed) => {
  const query = await Effect.runPromise(read(new URLSearchParams(search)))
  return query.apply(input)
}

const keys = (input: Feed) => input.items.map((entry) => entry.key)

test("include keeps the items any word is in, and exclude drops them, ignoring case", async () => {
  const input = feed(
    item("cat", 3, { title: "Cat videos" }),
    item("dog", 2, { title: "Dog videos", description: "with a CAT cameo" }),
    item("bird", 1, { title: "Bird videos" }),
  )
  // The dog's description mentions a cat, so it matches too.
  expect(keys(await apply("include= Cat ,bird", input))).toEqual(["cat", "dog", "bird"])
  expect(keys(await apply("exclude=cat", input))).toEqual(["bird"])
  expect(keys(await apply("include=videos&exclude=dog", input))).toEqual(["cat", "bird"])
  expect(keys(await apply("include=,,", input))).toEqual(["cat", "dog", "bird"])
  expect(keys(await apply("", input))).toEqual(["cat", "dog", "bird"])
})

test("limit keeps the newest items and refuses anything but a positive whole number", async () => {
  const input = feed(item("cat", 3), item("dog", 2), item("bird", 1))
  expect(keys(await apply("limit=2", input))).toEqual(["cat", "dog"])
  expect(keys(await apply("limit=100", input))).toEqual(["cat", "dog", "bird"])
  for (const value of ["0", "-1", "1.5", "two", ""])
    await expect(apply(`limit=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
})

test("min and max keep items by duration, inclusively, and keep items with no duration", async () => {
  const input = feed(
    item("short", 4, { duration: 30_000 }),
    item("ten", 3, { duration: 600_000 }),
    item("long", 2, { duration: 5_400_000 }),
    item("unknown", 1, { duration: null }),
  )
  expect(keys(await apply("min=10m", input))).toEqual(["ten", "long", "unknown"])
  expect(keys(await apply("max=600", input))).toEqual(["short", "ten", "unknown"])
  expect(keys(await apply("min=90s&max=1h30m", input))).toEqual(["ten", "long", "unknown"])
  expect(keys(await apply("min=1h", input))).toEqual(["long", "unknown"])
  expect(keys(await apply("max=1H&limit=2", input))).toEqual(["short", "ten"])
})

test("min and max refuse anything but a duration that fits", async () => {
  const input = feed(item("cat", 1, { duration: 60_000 }))
  for (const value of ["", "-1", "1.5", "10 minutes", "m", "1d", "10m1x", "9".repeat(400)]) {
    await expect(apply(`min=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
    await expect(apply(`max=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
  }
  await expect(apply(`min=${"9".repeat(20)}h`, input)).rejects.toBeInstanceOf(InvalidInput)
})

test("Unknown parameters are ignored and the known ones round-trip for the self link", async () => {
  const query = await Effect.runPromise(
    read(new URLSearchParams("foo=x&limit=2&max=1h&include=a,b&min=90")),
  )
  expect(query.search).toBe("?include=a%2Cb&min=90&max=1h&limit=2")
  expect((await Effect.runPromise(read(new URLSearchParams("")))).search).toBe("")
})
