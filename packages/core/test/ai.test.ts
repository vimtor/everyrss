import { expect, test } from "bun:test"
import { Experimental_DecisionMockModelV4, MockLanguageModelV4 } from "ai/test"
import { AI } from "../src/ai.ts"
import { Format, Plugin } from "../src/index.ts"
import type { Item } from "../src/schema.ts"
import { memoryStore, testEngine } from "../src/testing.ts"
import type { Store } from "../src/testing.ts"
import { item } from "./fixtures.ts"

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0]
type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>
type DecideOptions = Parameters<Experimental_DecisionMockModelV4["doDecide"]>[0]
type DecideResult = Awaited<ReturnType<Experimental_DecisionMockModelV4["doDecide"]>>

interface Sent {
  readonly item: number
  readonly title: string
  readonly author?: string
  readonly description?: string
  readonly transcript?: string
  readonly minutes?: number
  readonly kind: string
}

/** A provider whose items are whatever `upstream.items` holds, as a plugin author would write one. */
function listProvider(items: readonly Item[]) {
  const upstream = { items }
  const plugin = Plugin.define({
    id: "list",
    providers: [
      {
        id: "list",
        matches: (url) => url.hostname === "list.example",
        ref: (url) => url.pathname.slice(1) || undefined,
        url: (ref) => new URL(`https://list.example/${ref}`),
        resolve: async (url) => ({
          key: url.pathname.slice(1),
          url: url.href,
          name: "List",
          image: null,
        }),
        fetch: async () => ({ items: upstream.items }),
      },
    ],
  })
  return { upstream, plugin }
}

const engineWith = (items: readonly Item[], step: Plugin.Plugin, store: Store = memoryStore()) => {
  const { upstream, plugin } = listProvider(items)
  const engine = testEngine({
    plugins: [plugin, step, Format.json()],
    routes: [],
    store,
    limit: 100,
  })
  return { upstream, engine }
}

const keys = (feed: readonly Item[] | null) => (feed ?? []).map((entry) => entry.key)

const userText = (options: CallOptions) =>
  options.prompt
    .flatMap((message) =>
      message.role === "user"
        ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    )
    .join("\n")

/** The items a prompt sends, between its <items> tags. */
const sentItems = (options: CallOptions): Sent[] =>
  JSON.parse(/<items>\n([\s\S]*)\n<\/items>/.exec(userText(options))?.[1] ?? "[]")

const reply = (value: unknown): GenerateResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  finishReason: { unified: "stop", raw: undefined },
  usage: {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 10, text: 10, reasoning: undefined },
  },
  warnings: [],
})

/** A language model answering `keep` for each item it's sent; undefined leaves an item out. */
function keeper(keep: (sent: Sent) => boolean | undefined) {
  const calls: Sent[][] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const sent = sentItems(options)
      calls.push(sent)
      return reply({
        answers: sent.flatMap((entry) => {
          const answer = keep(entry)
          return answer === undefined ? [] : [{ item: entry.item, keep: answer }]
        }),
      })
    },
  })
  return { model, calls }
}

/** A language model rewriting each item it's sent with `write`; undefined leaves an item out. */
function writer(write: (sent: Sent) => string | undefined) {
  const calls: Sent[][] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const sent = sentItems(options)
      calls.push(sent)
      return reply({
        results: sent.flatMap((entry) => {
          const text = write(entry)
          return text === undefined ? [] : [{ item: entry.item, text }]
        }),
      })
    },
  })
  return { model, calls }
}

const stateItems = (options: DecideOptions): Sent[] => {
  const part = options.state.find((entry) => entry.type === "json")
  return part?.type === "json" ? (part.value as unknown as { items: Sent[] }).items : []
}

/** A decision model giving each item the probability `answer` returns, or refusing it. */
function decider(answer: (sent: Sent, batch: readonly Sent[]) => number | "refuse") {
  const calls: Sent[][] = []
  const model = new Experimental_DecisionMockModelV4({
    doDecide: async (options): Promise<DecideResult> => {
      const sent = stateItems(options)
      calls.push(sent)
      expect(Object.keys(options.questions)).toEqual(sent.map((entry) => `item_${entry.item}`))
      return {
        answers: Object.fromEntries(
          sent.map((entry) => {
            const value = answer(entry, sent)
            return [
              `item_${entry.item}`,
              value === "refuse"
                ? { type: "refusal" as const }
                : { type: "boolean" as const, probability: value },
            ]
          }),
        ),
        warnings: [],
      }
    },
  })
  return { model, calls }
}

const titled = (count: number) =>
  Array.from({ length: count }, (_, index) => item(`i${index}`, count - index))

test("AI.filter keeps the items a language model says match, and sends their text", async () => {
  const { model, calls } = keeper((sent) => sent.title.startsWith("cook"))
  const items = [
    item("cook-pasta", 3, {
      description: "Boil water.\n\nTranscript\n0:00 Today we make pasta",
      duration: 90_000,
    }),
    item("reaction", 2),
    item("cook-rice", 1),
  ]
  const { engine } = engineWith(items, AI.filter({ model, keep: "videos about cooking" }))
  const source = await engine.open("list", "one")
  expect(keys(source.feed)).toEqual(["cook-pasta", "cook-rice"])
  expect(calls).toHaveLength(1)
  expect(calls[0]?.[0]).toEqual({
    item: 1,
    title: "cook-pasta",
    author: "Author",
    description: "Boil water.",
    minutes: 1.5,
    kind: "video",
    transcript: "0:00 Today we make pasta",
  })
  expect(calls[0]?.[1]).toEqual({ item: 2, title: "reaction", author: "Author", kind: "video" })
  const call = model.doGenerateCalls[0]
  expect(call && userText(call)).toContain("<keep>\nvideos about cooking\n</keep>")
})

test("AI.filter trims long descriptions and transcripts before sending them", async () => {
  const { model, calls } = keeper(() => true)
  const long = "word ".repeat(2_000)
  const { engine } = engineWith(
    [item("a", 1, { description: `${long}\n\nTranscript\n${long}` })],
    AI.filter({ model, keep: "anything" }),
  )
  await engine.open("list", "one")
  const sent = calls[0]?.[0]
  expect(sent?.description?.length).toBe(1_500)
  expect(sent?.transcript?.length).toBe(2_000)
})

test("AI.filter asks a decision model a boolean question per item, keeping them by threshold", async () => {
  const probability: Record<string, number> = { a: 0.9, b: 0.6, c: 0.2 }
  const items = [item("a", 3), item("b", 2), item("c", 1)]
  const loose = decider((sent) => probability[sent.title] ?? 0)
  const looseEngine = engineWith(items, AI.filter({ model: loose.model, keep: "good ones" }))
  expect(keys((await looseEngine.engine.open("list", "one")).feed)).toEqual(["a", "b"])
  expect(loose.calls.map((batch) => batch.length)).toEqual([3])

  const strict = decider((sent) => probability[sent.title] ?? 0)
  const strictEngine = engineWith(
    items,
    AI.filter({ model: strict.model, keep: "good ones", threshold: 0.8 }),
  )
  expect(keys((await strictEngine.engine.open("list", "one")).feed)).toEqual(["a"])
})

test("AI.filter asks about 20 items per call, or its batch", async () => {
  const twenty = keeper(() => true)
  await engineWith(titled(45), AI.filter({ model: twenty.model, keep: "all" })).engine.open(
    "list",
    "one",
  )
  expect(twenty.calls.map((batch) => batch.length)).toEqual([20, 20, 5])
  expect(twenty.calls[2]?.map((sent) => sent.item)).toEqual([1, 2, 3, 4, 5])

  const ten = keeper(() => true)
  await engineWith(titled(25), AI.filter({ model: ten.model, keep: "all", batch: 10 })).engine.open(
    "list",
    "one",
  )
  expect(ten.calls.map((batch) => batch.length)).toEqual([10, 10, 5])
})

test("AI.filter saves each answer, and asks again when keep, the model or threshold change", async () => {
  const store = memoryStore()
  const first = keeper((sent) => sent.title !== "b")
  const { upstream, engine } = engineWith(
    [item("a", 2), item("b", 1)],
    AI.filter({ model: first.model, keep: "not b" }),
    store,
  )
  let source = await engine.open("list", "one")
  source = await engine.refresh(source)
  expect(keys(source.feed)).toEqual(["a"])
  expect(first.calls).toHaveLength(1)

  // Only the new item is asked about.
  upstream.items = [item("new", 3), ...upstream.items]
  source = await engine.refresh(source)
  expect(keys(source.feed)).toEqual(["new", "a"])
  expect(first.calls.map((batch) => batch.map((sent) => sent.title))).toEqual([["a", "b"], ["new"]])

  const changed = keeper(() => true)
  const again = engineWith(
    upstream.items,
    AI.filter({ model: changed.model, keep: "anything" }),
    store,
  )
  expect(keys((await again.engine.refresh(source)).feed)).toEqual(["new", "a", "b"])
  expect(changed.calls.map((batch) => batch.length)).toEqual([3])

  const other = keeper(() => true)
  const renamed = new MockLanguageModelV4({ modelId: "other", doGenerate: other.model.doGenerate })
  await engineWith(
    upstream.items,
    AI.filter({ model: renamed, keep: "anything" }),
    store,
  ).engine.refresh(source)
  expect(other.calls).toHaveLength(1)

  const decide = decider(() => 1)
  const thresholds = [0.5, 0.9, 0.9]
  for (const threshold of thresholds)
    await engineWith(
      upstream.items,
      AI.filter({ model: decide.model, keep: "anything", threshold }),
      store,
    ).engine.refresh(source)
  expect(decide.calls).toHaveLength(2)
})

test("AI.filter holds back items it got no answer for, and asks about them next refresh", async () => {
  let answered = false
  const { model, calls } = keeper((sent) =>
    sent.title === "late" ? (answered ? true : undefined) : sent.title === "keep",
  )
  const { engine } = engineWith(
    [item("keep", 3), item("drop", 2), item("late", 1)],
    AI.filter({ model, keep: "keep" }),
  )
  let source = await engine.open("list", "one")
  expect(keys(source.feed)).toEqual(["keep"])
  answered = true
  source = await engine.refresh(source)
  expect(keys(source.feed)).toEqual(["keep", "late"])
  source = await engine.refresh(source)
  expect(calls.map((batch) => batch.map((sent) => sent.title))).toEqual([
    ["keep", "drop", "late"],
    ["late"],
  ])
})

test("AI.filter failures hold the items back without failing the refresh, and tell onError", async () => {
  let failing = true
  const errors: unknown[] = []
  const calls: number[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls.push(sentItems(options).length)
      if (failing) throw new Error("Invalid API key")
      return reply({ answers: sentItems(options).map((sent) => ({ item: sent.item, keep: true })) })
    },
  })
  const { engine } = engineWith(
    [item("a", 2), item("b", 1)],
    AI.filter({
      model,
      keep: "anything",
      onError: (error) => {
        errors.push(error)
        throw new Error("A broken logger doesn't fail the refresh either")
      },
    }),
  )
  let source = await engine.open("list", "one")
  expect(keys(source.feed)).toEqual([])
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain("Invalid API key")

  // Answers that aren't the expected shape are no answers either.
  const garbled = new MockLanguageModelV4({ doGenerate: async () => reply({ nope: true }) })
  const other = engineWith([item("a", 1)], AI.filter({ model: garbled, keep: "anything" }))
  expect(keys((await other.engine.open("list", "one")).feed)).toEqual([])

  failing = false
  source = await engine.refresh(source)
  expect(keys(source.feed)).toEqual(["a", "b"])
  expect(calls).toEqual([2, 2])
})

test("AI.filter asks refused items alone and the rest together, holding back ones still refused", async () => {
  // "touchy" is refused next to other items, but answered alone; "never" is always refused.
  const { model, calls } = decider((sent, batch) =>
    sent.title === "never" || (sent.title === "touchy" && batch.length > 1) ? "refuse" : 0.9,
  )
  const errors: unknown[] = []
  const { engine } = engineWith(
    [item("a", 4), item("touchy", 3), item("never", 2), item("b", 1)],
    AI.filter({ model, keep: "anything", onError: (error) => errors.push(error) }),
  )
  let source = await engine.open("list", "one")
  expect(keys(source.feed)).toEqual(["a", "touchy", "b"])
  const titles = calls.map((batch) => batch.map((sent) => sent.title).join(","))
  expect(titles[0]).toBe("a,touchy,never,b")
  expect(titles.slice(1).sort()).toEqual(["a,b", "never", "touchy"])
  expect(errors).toHaveLength(1)

  calls.length = 0
  source = await engine.refresh(source)
  expect(keys(source.feed)).toEqual(["a", "touchy", "b"])
  expect(calls.map((batch) => batch.map((sent) => sent.title))).toEqual([["never"]])
})

test("AI.transform rewrites a field, saves it, and keeps the rest of the item current", async () => {
  const { model, calls } = writer((sent) => `Resumen de ${sent.title}`)
  const { upstream, engine } = engineWith(
    [item("a", 2, { description: "Long text" }), item("b", 1)],
    AI.transform({ model, field: "description", prompt: "Summarise in Spanish" }),
  )
  let source = await engine.open("list", "one")
  expect(source.feed?.map((entry) => entry.description)).toEqual(["Resumen de a", "Resumen de b"])
  const call = model.doGenerateCalls[0]
  expect(call && userText(call)).toContain("<instructions>\nSummarise in Spanish\n</instructions>")

  upstream.items = [item("a", 2, { title: "Renamed", description: "Long text" }), item("b", 1)]
  source = await engine.refresh(source)
  expect(source.feed?.[0]).toMatchObject({ title: "Renamed", description: "Resumen de a" })
  expect(calls).toHaveLength(1)
})

test("AI.transform leaves items it got no text for as they are, and asks again next refresh", async () => {
  let failing = true
  const { model, calls } = writer((sent) =>
    sent.title === "b" && failing ? undefined : sent.title.toUpperCase(),
  )
  const { engine } = engineWith(
    [item("a", 2), item("b", 1)],
    AI.transform({ model, field: "title", prompt: "Uppercase it" }),
  )
  let source = await engine.open("list", "one")
  expect(source.feed?.map((entry) => entry.title)).toEqual(["A", "b"])
  failing = false
  source = await engine.refresh(source)
  expect(source.feed?.map((entry) => entry.title)).toEqual(["A", "B"])
  expect(calls.map((batch) => batch.length)).toEqual([2, 1])

  const broken = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("Overloaded")
    },
  })
  const other = engineWith(
    [item("a", 1)],
    AI.transform({ model: broken, field: "title", prompt: "x" }),
  )
  expect((await other.engine.open("list", "one")).feed?.map((entry) => entry.title)).toEqual(["a"])
})

test("AI steps check their options when they're made", () => {
  const { model } = decider(() => 1)
  // A decision model's type isn't a language model's, but JavaScript callers can still pass one.
  const decision = model as unknown as Parameters<typeof AI.transform>[0]["model"]
  expect(() => AI.transform({ model: decision, field: "title", prompt: "Translate" })).toThrow(
    "AI.transform() needs a language model, and mock-provider:mock-model-id is a decision model",
  )
  const language = keeper(() => true).model
  expect(() => AI.filter({ model: language, keep: " " })).toThrow("needs a description")
  expect(() => AI.filter({ model, keep: "x", threshold: 2 })).toThrow("threshold from 0 to 1")
  expect(() => AI.filter({ model: language, keep: "x", batch: 0 })).toThrow("batch of 1 or more")
  const scores = new Experimental_DecisionMockModelV4({ supportedQuestionTypes: ["score"] })
  expect(() => AI.filter({ model: scores, keep: "x" })).toThrow("answers boolean questions")
  // Different settings are different plugins; the same ones would be a duplicate.
  expect(AI.filter({ model, keep: "x" }).id).not.toBe(AI.filter({ model, keep: "y" }).id)
  expect(AI.filter({ model, keep: "x" }).id).toBe(AI.filter({ model, keep: "x" }).id)
  expect(AI.filter({ model: "openai/gpt-6", keep: "x" }).id).toMatch(/^ai-filter-/)
})

test("Only everyrss/ai imports the ai package", async () => {
  const transpiler = new Bun.Transpiler({ loader: "ts" })
  const imports = async (entry: string) => {
    const seen = new Set<string>()
    const external = new Set<string>()
    const visit = async (path: string) => {
      if (seen.has(path) || !path.endsWith(".ts")) return
      seen.add(path)
      for (const found of transpiler.scanImports(await Bun.file(path).text())) {
        if (found.path.startsWith(".")) await visit(new URL(found.path, `file://${path}`).pathname)
        else external.add(found.path)
      }
    }
    await visit(new URL(entry, import.meta.url).pathname)
    return external
  }
  for (const entry of ["../src/index.ts", "../src/effect/index.ts", "../src/testing.ts"])
    expect(
      [...(await imports(entry))].filter((name) => name === "ai" || name.startsWith("ai/")),
    ).toEqual([])
  expect(await imports("../src/ai.ts")).toContain("ai")
})
