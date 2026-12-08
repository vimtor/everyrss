const entities: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  hellip: "\u2026",
  ldquo: "\u201C",
  lsquo: "\u2018",
  lt: "<",
  mdash: "\u2014",
  nbsp: " ",
  ndash: "\u2013",
  quot: '"',
  rdquo: "\u201D",
  rsquo: "\u2019",
}

const entity = (value: string, name: string) => {
  if (name.startsWith("#")) {
    const hex = name[1] === "x" || name[1] === "X"
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
    const valid = Number.isInteger(point) && point > 0 && point <= 0x10ffff
    return valid && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : value
  }
  return entities[name.toLowerCase()] ?? value
}

/** Text with HTML's character references, such as `&amp;` or `&#8217;`, decoded. */
export const decodeEntities = (value: string) =>
  value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => entity(whole, name))

// A tag, not just any angle brackets: descriptions also hold text like "2 < 3".
const tag = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\s*\/?>/gi

/** Plain text from text that may hold HTML, such as show notes: paragraphs apart by a blank
 * line, line breaks within them kept. */
export const htmlToText = (value: string) =>
  decodeEntities(
    value
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|h[1-6]|li|blockquote|tr)>/gi, "\n\n")
      .replace(tag, ""),
  )
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter((line) => line !== "")
        .join("\n"),
    )
    .filter((paragraph) => paragraph !== "")
    .join("\n\n")
