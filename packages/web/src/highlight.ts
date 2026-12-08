const esc = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/** Keywords (k), punctuation (p) and comments (c) go grey, strings (s) and numbers (n) orange, calls (f) darker. */
type Kind = "k" | "p" | "s" | "n" | "f" | "c"

const span = (kind: Kind | null, text: string) =>
  kind === null ? esc(text) : `<span class="${kind}">${esc(text)}</span>`

const keywords = new Set(
  `as async await break case catch class const continue default delete do else export extends false
  finally for from function if import in instanceof interface let new null of readonly return satisfies
  static switch this throw true try type typeof undefined var void while yield`.split(/\s+/),
)

const scriptTokens =
  /(\/\/.*|\/\*[^]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(`(?:\\.|\$\{[^}]*\}|[^`\\])*`)|(0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)|([a-z_$][\w$]*)|(\s+)|(\.\.\.|[^])/giy
const regexLiteral = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y
const call = /\s*\(/y

/** A `/` starts a regular expression after these, and divides after anything else. */
const beforeRegex = (previous: string) =>
  previous === "" || /^[(,=:[!&|?{};]$/.test(previous) || previous === "return"

function template(text: string) {
  return text
    .split(/(\$\{[^}]*\})/)
    .map((part, index) =>
      index % 2 === 0
        ? span("s", part)
        : span("p", "${") + script(part.slice(2, -1)) + span("p", "}"),
    )
    .join("")
}

function script(code: string) {
  let html = ""
  let previous = ""
  // Its own copy: a template's `${}` highlights its inside with this function too.
  const scriptToken = new RegExp(scriptTokens)
  for (let match = scriptToken.exec(code); match; match = scriptToken.exec(code)) {
    const [text, comment, string, backtick, number, word, space] = match
    const end = scriptToken.lastIndex
    if (space !== undefined) {
      html += text
      continue
    }
    if (comment !== undefined) {
      html += span("c", text)
      continue
    }
    if (string !== undefined) html += span("s", text)
    else if (backtick !== undefined) html += template(text)
    else if (number !== undefined) html += span("n", text)
    else if (word !== undefined) {
      call.lastIndex = end
      const kind = previous === "." ? "f" : keywords.has(word) ? "k" : call.test(code) ? "f" : null
      html += span(kind, text)
    } else if (text === "/" && beforeRegex(previous)) {
      regexLiteral.lastIndex = end - 1
      const regex = regexLiteral.exec(code)
      if (regex) {
        html += span("s", regex[0])
        scriptToken.lastIndex = regexLiteral.lastIndex
      } else html += span("p", text)
    } else html += span("p", text)
    previous = text
  }
  return html
}

const jsonToken =
  /("(?:\\.|[^"\\\n])*")(?=\s*:)|("(?:\\.|[^"\\\n])*")|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)|(true|false|null)\b|(\s+)|([^])/giy

function json(code: string) {
  let html = ""
  jsonToken.lastIndex = 0
  for (let match = jsonToken.exec(code); match; match = jsonToken.exec(code)) {
    const [text, key, string, number, literal, space] = match
    html +=
      key !== undefined || space !== undefined
        ? esc(text)
        : span(
            string !== undefined
              ? "s"
              : number !== undefined
                ? "n"
                : literal !== undefined
                  ? "k"
                  : "p",
            text,
          )
  }
  return html
}

const shellToken =
  /(#.*)|("(?:\\.|[^"\\])*"|'[^']*')|([|&;<>\\$]+)|(\n)|([^\S\n]+)|([^\s|&;<>"'#]+)/y

function shell(code: string) {
  let html = ""
  let command = true
  shellToken.lastIndex = 0
  for (let match = shellToken.exec(code); match; match = shellToken.exec(code)) {
    const [text, comment, string, operator, newline, space] = match
    if (newline !== undefined || space !== undefined) {
      html += text
      if (newline !== undefined) command = true
      continue
    }
    if (comment !== undefined) html += span("c", text)
    else if (string !== undefined) html += span("s", text)
    else if (operator !== undefined) html += span("p", text)
    else html += span(command ? "f" : null, text)
    // `|`, `&&` and `;` start another command, and a `$` prompt leaves the next word one.
    if (operator !== "$") command = operator !== undefined && operator !== "\\"
  }
  return html
}

const languages: Record<string, (code: string) => string> = {
  ts: script,
  typescript: script,
  js: script,
  javascript: script,
  json,
  sh: shell,
  bash: shell,
  shell,
}

/** Runs of punctuation such as `()` and `}),` in one span instead of one each. */
const merge = (html: string) =>
  html.replace(
    /(?:<span class="p">[^<]*<\/span>){2,}/g,
    (run) => `<span class="p">${run.replace(/<[^>]+>/g, "")}</span>`,
  )

/** A code block as HTML with spans to colour it, or `null` for a language it doesn't know. */
export function highlight(code: string, lang: string) {
  const language = languages[lang.toLowerCase()]
  return language === undefined ? null : merge(language(code))
}
