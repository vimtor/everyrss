import { marked, type Tokens } from "marked"
import template from "./docs.html"
import markdown from "./docs.md"
import { highlight } from "./highlight.ts"

/** A heading's id, so the page's in-page links such as `#errors` land. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

marked.use({
  renderer: {
    // The page's header already names it.
    heading({ tokens, depth }: Tokens.Heading) {
      if (depth === 1) return ""
      const text = this.parser.parseInline(tokens, this.parser.textRenderer)
      return `<h${depth} id="${slug(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`
    },
    code({ text, lang }: Tokens.Code) {
      const html = highlight(text.replace(/\n$/, ""), lang ?? "")
      return html === null ? false : `<pre><code class="language-${lang}">${html}\n</code></pre>\n`
    },
  },
})

/** The docs page's HTML, rendered once: the markdown doesn't change while the Worker runs. */
export const docsPage = template.replace("<!-- content -->", () =>
  marked.parse(markdown, { async: false }),
)

/** The raw markdown, for `/docs.md` and clients that ask for it. */
export const docsMarkdown = markdown
