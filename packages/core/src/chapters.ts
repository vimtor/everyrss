import { Effect } from "effect"
import { stepPlugin } from "./plugin-core.ts"
import type { Plugin } from "./plugin-core.ts"
import { toChapters } from "./schema.ts"
import type { Chapter, Item, Source } from "./schema.ts"

/** `H:MM:SS` or `M:SS`, the way descriptions write them, in milliseconds. */
const clock = (value: string) => {
  const parts = value.split(":").map(Number)
  if (parts.slice(1).some((part) => part >= 60)) return undefined
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

// "0:00 Intro", "- 12:34 - Topic", "(1:02:03) Outro" or "[12:34] Topic".
const line =
  /^\s*(?:[-–—•*▶►]\s*)?[([]?(\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2})[)\]]?(?:\s*[-–—:|.]\s*|\s+)(\S.*)$/u

/**
 * The chapters a description lists one per line with their start first, such as `0:00 Intro` and
 * `12:34 Topic`, the way YouTube reads them: the first at 0:00, at least three, each later than the
 * one before. Lines between them that aren't chapters are skipped. None when they don't qualify.
 */
export function parseChapters(description: string): readonly Chapter[] {
  const chapters: Chapter[] = []
  for (const text of description.split(/\r?\n/)) {
    const match = line.exec(text)
    if (match === null) continue
    const start = clock(match[1] ?? "")
    const title = (match[2] ?? "").trim()
    if (start === undefined || title === "") continue
    if (chapters.length === 0 && start !== 0) continue
    const previous = chapters.at(-1)
    // A second list, or a timestamp out of order, ends the first.
    if (previous !== undefined && start <= previous.start) break
    chapters.push({ start, title })
  }
  return chapters.length >= 3 ? chapters : []
}

/** `HH:MM:SS`, with milliseconds when there are any, as Podlove Simple Chapters writes starts. */
export const normalPlayTime = (milliseconds: number) => {
  const total = Math.floor(milliseconds / 1000)
  const rest = Math.round(milliseconds % 1000)
  const pad = (value: number, length = 2) => String(value).padStart(length, "0")
  const time = `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
  return rest === 0 ? time : `${time}.${pad(rest, 3)}`
}

/** Milliseconds from a Podlove Simple Chapters start, such as `00:12:34.500`, `12:34` or `754`. */
export function parseNormalPlayTime(value: string): number | undefined {
  const match = /^(?:(?:(\d+):)?(\d{1,2}):)?(\d{1,2}|\d+)(?:\.(\d{1,3}))?$/.exec(value.trim())
  if (match === null) return undefined
  const [, hours, minutes, seconds, fraction] = match
  if (minutes !== undefined && Number(seconds) >= 60) return undefined
  if (hours !== undefined && Number(minutes) >= 60) return undefined
  const whole = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60 + Number(seconds)
  return whole * 1000 + Number((fraction ?? "0").padEnd(3, "0"))
}

export interface ChaptersOptions {
  /** Defaults to `chapters`. */
  readonly id?: string
  /** Only run for some sources. */
  readonly appliesTo?: (source: Source) => boolean
}

const withChapters = (item: Item): Item => {
  if (toChapters(item.metadata.chapters).length > 0) return item
  const chapters = parseChapters(item.description)
  return chapters.length === 0 ? item : { ...item, metadata: { ...item.metadata, chapters } }
}

/**
 * Reads chapters from each item's description, such as YouTube's `0:00 Intro` lines or a
 * podcast's show notes, into `item.metadata.chapters` as `{ start, title }` with `start` in
 * milliseconds. Items that already have chapters keep them.
 */
export function chapters(options: ChaptersOptions = {}): Plugin {
  const id = options.id ?? "chapters"
  return stepPlugin(
    "chapters",
    options.appliesTo === undefined ? { id } : { id, appliesTo: options.appliesTo },
    (item) => Effect.succeed(withChapters(item)),
  )
}
