import { definePlugin } from "../plugin-core.ts"
import type { Format } from "../plugin-core.ts"

/** A plugin with one format, served under its `file` name such as `atom.xml`. */
export const define = (format: Format) =>
  definePlugin({ id: `format:${format.file}`, formats: [format] })

export {
  atom,
  ical,
  json,
  markdown,
  matter,
  rss,
  type FormatOptions as Options,
} from "../formats.ts"
export type { Format } from "../plugin-core.ts"
