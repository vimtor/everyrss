import { InvalidInput } from "./errors.ts"
import { keepIf } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

// Common words, enough to place short Latin-script text without a full language model.
const stopwords = new Map(
  Object.entries({
    en: "the and to of is in that it for with you this on are be as at have from or by not was what your we will can how why my i",
    es: "el la los las de que y en un una por con para es del al se su como pero mas este esta entre cuando muy sin sobre tambien porque todos todo",
    fr: "le la les de des du et en un une est que qui pour dans avec sur pas au aux ce cette il elle plus mais comme par sont nous vous tout",
    de: "der die das und in den von zu mit sich des auf fur ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei um wir was",
    it: "il la le di che e un una per con non si da del al in dei come piu anche questo questa sono tra quando molto della delle degli nel nella siamo essere avere tutti dopo prima solo senza ogni",
    pt: "o a os as de que e do da em um uma para com nao dos das se na no por mais como mas ao ele ela entre tambem muito melhor filme estamos falar tempos",
    nl: "de het een en van in is dat op te met voor niet zijn er aan om ook als maar bij of uit dan door naar nog dit deze",
    tr: "bir ve bu icin ile da de o ne cok daha gibi olarak ama her en kadar sonra var yok ki mi mu sey",
    pl: "i w z na do nie ze sie jest o to ale dla jak po od za przez przy oraz czy sa byc ma tym tego bardzo jestesmy aby",
    id: "yang dan di ini itu dengan untuk dari dalam tidak akan pada juga ke karena ada bisa sudah saya kami kita mereka adalah sebuah",
  }).map(([language, words]) => [language, new Set(words.split(" "))] as const),
)

const letters = /\p{L}/gu
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length

const scripts = [
  { language: "zh", pattern: /\p{Script=Han}/gu },
  { language: "ru", pattern: /\p{Script=Cyrillic}/gu },
  { language: "ar", pattern: /\p{Script=Arabic}/gu },
  { language: "he", pattern: /\p{Script=Hebrew}/gu },
  { language: "el", pattern: /\p{Script=Greek}/gu },
  { language: "hi", pattern: /\p{Script=Devanagari}/gu },
  { language: "bn", pattern: /\p{Script=Bengali}/gu },
  { language: "th", pattern: /\p{Script=Thai}/gu },
]

/** The language of a writing system, where one is enough to tell: Ukrainian, Urdu and Persian
 * stand out from their scripts by a few letters. */
function scriptLanguage(script: string, text: string) {
  if (script === "ru") return /[іїєґ]/iu.test(text) ? "uk" : "ru"
  if (script === "ar") {
    if (/[ٹڈڑںےھہۂۓ]/u.test(text)) return "ur"
    if (/[پچژگ]/u.test(text)) return "fa"
    return "ar"
  }
  return script
}

function fromScript(text: string): string | undefined {
  const total = count(text, letters)
  if (total === 0) return undefined
  const kana = count(text, /\p{Script=Hiragana}|\p{Script=Katakana}/gu)
  // Chinese doesn't mix kana into its text: any kana next to Han makes it Japanese, even when
  // most of the title is kanji.
  if (kana > 0 && (count(text, /\p{Script=Han}/gu) > 0 || kana * 5 >= total)) return "ja"
  const hangul = count(text, /\p{Script=Hangul}/gu)
  if (hangul >= 3 && hangul * 5 >= total) return "ko"
  const ranked = scripts
    .map((script) => ({ ...script, found: count(text, script.pattern) }))
    .sort((a, b) => b.found - a.found)
  const first = ranked[0]
  if (first === undefined || first.found < 3 || first.found * 5 < total) return undefined
  return scriptLanguage(first.language, text)
}

function fromWords(text: string): string | undefined {
  const tokens =
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[a-z]+/g) ?? []
  let best: { language: string; score: number } | undefined
  let second = 0
  for (const [language, words] of stopwords) {
    let score = 0
    for (const token of tokens) if (words.has(token)) score += Math.min(token.length + 1, 8)
    if (score === 0) continue
    if (best === undefined || score > best.score) {
      second = best?.score ?? 0
      best = { language, score }
    } else if (score > second) second = score
  }
  // One lone common word, or a close second guess, means the text is too short or too mixed to
  // place, and keeping it is safer than dropping it.
  if (best === undefined || best.score < 4 || best.score < second + 2) return undefined
  return best.language
}

/** An ISO 639-1 code for a text, from its writing system or its common words. */
export const detectLanguage = (text: string): string | undefined =>
  fromScript(text) ?? fromWords(text)

export interface LanguageOptions {
  /** ISO 639-1 codes to keep, such as `["en", "es"]`. Case and region don't matter. */
  readonly allow: readonly string[]
}

const primary = (tag: string) => tag.trim().toLowerCase().split(/[-_]/)[0] ?? ""

const undetermined = new Set(["", "und", "zxx", "mul"])

const languageOf = (item: Item) => {
  const declared = item.language === undefined ? undefined : primary(item.language)
  if (declared !== undefined && !undetermined.has(declared)) return declared
  return detectLanguage(item.title) ?? detectLanguage(`${item.title}\n${item.description}`)
}

/** Keeps items in the languages in `allow`, from what providers say or from their text. Items
 * whose language can't be told pass through. */
export const language = (options: LanguageOptions) => {
  const allowed = new Set(options.allow.map(primary).filter((code) => code.length > 0))
  if (allowed.size === 0)
    throw new InvalidInput({ message: "Filter.language() needs at least one language" })
  return keepIf("language", (item) => {
    const found = languageOf(item)
    return found === undefined || allowed.has(primary(found))
  })
}
