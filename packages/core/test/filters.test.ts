import { expect, test } from "bun:test"
import { Effect } from "effect"
import { InvalidInput } from "../src/errors.ts"
import { filterQuery, read } from "../src/filters.ts"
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
  for (const value of ["", "-1", "1.5", "10 minutes", "m", "1y", "10m1x", "9".repeat(400)]) {
    await expect(apply(`min=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
    await expect(apply(`max=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
  }
  await expect(apply(`min=${"9".repeat(20)}h`, input)).rejects.toBeInstanceOf(InvalidInput)
})

test("min and max take days and weeks too", async () => {
  const input = feed(
    item("day", 2, { duration: 86_400_000 }),
    item("hour", 1, { duration: 3_600_000 }),
  )
  expect(keys(await apply("min=1d", input))).toEqual(["day"])
  expect(keys(await apply("max=1w", input))).toEqual(["day", "hour"])
})

const hour = 3_600_000
const day = 24 * hour

test("since keeps the items published within a span of the feed's time, inclusively", async () => {
  const now = 100 * day
  const input = {
    ...feed(
      item("hour", now - hour),
      item("day", now - day),
      item("week", now - 7 * day),
      item("month", now - 30 * day),
    ),
    now,
  }
  expect(keys(await apply("since=12h", input))).toEqual(["hour"])
  expect(keys(await apply("since=1d", input))).toEqual(["hour", "day"])
  expect(keys(await apply("since=7d", input))).toEqual(["hour", "day", "week"])
  expect(keys(await apply("since=1w", input))).toEqual(["hour", "day", "week"])
  expect(keys(await apply("since=2W", input))).toEqual(["hour", "day", "week"])
  expect(keys(await apply("since=1w1d&limit=1", input))).toEqual(["hour"])
  expect(keys(await apply("since=3600", input))).toEqual(["hour"])
  for (const value of ["", "-1d", "7 days", "d", "1y", "1.5d", `${"9".repeat(20)}w`])
    await expect(apply(`since=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
})

test("order=oldest lists the oldest items first, and limit then keeps the oldest N", async () => {
  const input = feed(item("c", 3), item("b", 2), item("a", 1))
  expect(keys(await apply("order=oldest", input))).toEqual(["a", "b", "c"])
  expect(keys(await apply("order=newest", input))).toEqual(["c", "b", "a"])
  expect(keys(await apply("order=Oldest&limit=2", input))).toEqual(["a", "b"])
  // Parameters apply in a fixed order, so where limit sits in the address doesn't matter.
  expect(keys(await apply("limit=2&order=oldest", input))).toEqual(["a", "b"])
  expect(keys(await apply("limit=2", input))).toEqual(["c", "b"])
  for (const value of ["", "random", "asc"])
    await expect(apply(`order=${value}`, input)).rejects.toBeInstanceOf(InvalidInput)
})

test("Unknown parameters are ignored and the known ones round-trip for the self link", async () => {
  const query = await Effect.runPromise(
    read(new URLSearchParams("foo=x&limit=2&order=oldest&max=1h&since=7d&include=a,b&min=90")),
  )
  expect(query.search).toBe("?include=a%2Cb&min=90&max=1h&since=7d&order=oldest&limit=2")
  expect((await Effect.runPromise(read(new URLSearchParams("")))).search).toBe("")
})

test("filterQuery writes the filters in a fixed order and drops other parameters", () => {
  expect(filterQuery(new URLSearchParams("limit=5&v=123&include=a,b"))).toBe(
    "?include=a%2Cb&limit=5",
  )
  expect(filterQuery(new URLSearchParams("include=a%2Cb&limit=5"))).toBe("?include=a%2Cb&limit=5")
  expect(filterQuery(new URLSearchParams("v=123&utm_source=x"))).toBe("")
  expect(filterQuery(new URLSearchParams(""))).toBe("")
})
