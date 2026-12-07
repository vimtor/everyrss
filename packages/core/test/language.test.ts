import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { detectLanguage, language } from "../src/language.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { Provider } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fakeHttp, item } from "./fixtures.ts"

test("detectLanguage() places texts by writing system and common words", () => {
  const samples: [string, string | undefined][] = [
    ["This is the best episode of the show", "en"],
    ["Este es el mejor episodio del año", "es"],
    ["Ceci est une très bonne émission de radio", "fr"],
    ["Das ist ein sehr gutes Buch und es ist nicht teuer", "de"],
    ["Siamo qui per parlare", "it"],
    ["O melhor filme de todos os tempos", "pt"],
    ["Het beste boek van het jaar", "nl"],
    ["Bu çok güzel bir gün ve her şey yolunda", "tr"],
    ["Jesteśmy tu aby porozmawiać", "pl"],
    ["Ini adalah sebuah cerita yang sangat bagus dan menarik", "id"],
    ["Привет, как дела? Это новый выпуск", "ru"],
    ["Привіт, як справи? Це новий випуск", "uk"],
    ["مرحبا هذا فيديو جديد", "ar"],
    ["یہ ایک نیا ویڈیو ہے", "ur"],
    ["ہم سب", "ur"],
    ["שלום זה סרטון חדש", "he"],
    ["Καλημέρα, αυτό είναι ένα νέο επεισόδιο", "el"],
    ["नमस्ते यह एक नया वीडियो है", "hi"],
    ["এটি একটি নতুন ভিডিও", "bn"],
    ["สวัสดีนี่คือวิดีโอใหม่", "th"],
    ["안녕하세요 새 영상입니다", "ko"],
    ["こんにちは新しい動画です", "ja"],
    ["日本の歴史", "ja"],
    ["東京都の観光名所", "ja"],
    ["你好这是一个新视频", "zh"],
    ["Qwrtzp", undefined],
    ["Tämä on suomalainen podcast", undefined],
    ["🎉🎉 42", undefined],
    ["Bonjour", undefined],
  ]
  for (const [text, expected] of samples)
    expect([text, detectLanguage(text)]).toEqual([text, expected])
})

test("The language step keeps allowed, detected and unknown items", async () => {
  const upstream: Item[] = [
    item("explicit-fr", 6, { language: "fr", title: "Este es el mejor episodio del año" }),
    item("region", 5, { language: "en-US" }),
    item("detected", 4, { title: "Este es el mejor episodio del año" }),
    item("unknown", 3, { title: "Qwrtzp", description: "42" }),
    item("description", 2, {
      title: "42",
      description: "Das ist ein sehr gutes Buch und es ist nicht teuer",
    }),
    item("japanese", 1, { title: "日本の歴史" }),
  ]
  const provider: Provider = {
    id: "test",
    matches: () => true,
    ref: () => "one",
    url: () => new URL("https://test.example/one"),
    resolve: () =>
      Effect.succeed({ key: "one", url: "https://test.example/one", name: "One", image: null }),
    fetch: () => Effect.succeed({ items: upstream }),
  }
  const engine = createEngine({
    store: memoryStore(),
    http: fakeHttp(() => undefined).http,
    plugins: [
      definePlugin({ id: "test", providers: [provider] }),
      language({ allow: ["EN", "es", "de", "ja"] }),
      rss(),
    ],
  })
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual([
    "region",
    "detected",
    "unknown",
    "description",
    "japanese",
  ])
})

test("The language step needs at least one language", () => {
  expect(() => language({ allow: [] })).toThrow("at least one language")
})
