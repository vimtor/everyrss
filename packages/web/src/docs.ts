import { marked, type Tokens } from "marked"
import template from "./docs.html"
import markdown from "./docs.md"

/** A heading's id, so the page's in-page links such as `#errors` land. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

marked.use({
  renderer: {
    heading({ tokens, depth }: Tokens.Heading) {
      const text = this.parser.parseInline(tokens, this.parser.textRenderer)
      return `<h${depth} id="${slug(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`
    },
  },
})

/** The docs page's HTML, rendered once: the markdown doesn't change while the Worker runs. */
export const docsPage = template.replace("<!-- content -->", () =>
  marked.parse(markdown, { async: false }),
)

/** The raw markdown, for `/docs.md` and clients that ask for it. */
export const docsMarkdown = markdown
