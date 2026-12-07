import { marked } from "marked"
import template from "./docs.html"
import markdown from "./docs.md"

/** The docs page's HTML, rendered once: the markdown doesn't change while the Worker runs. */
export const docsPage = template.replace("<!-- content -->", () =>
  marked.parse(markdown, { async: false }),
)

/** The raw markdown, for `/docs.md` and clients that ask for it. */
export const docsMarkdown = markdown
