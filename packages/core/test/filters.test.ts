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

test("Unknown parameters are ignored and the known ones round-trip for the self link", async () => {
  const query = await Effect.runPromise(read(new URLSearchParams("foo=x&limit=2&include=a,b")))
  expect(query.search).toBe("?include=a%2Cb&limit=2")
  expect((await Effect.runPromise(read(new URLSearchParams("")))).search).toBe("")
})
