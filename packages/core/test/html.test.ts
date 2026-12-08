import { expect, test } from "bun:test"
import { decodeEntities, htmlToText } from "../src/html.ts"

test("decodeEntities() decodes named and numeric references and leaves unknown ones", () => {
  expect(decodeEntities("A &amp; B &#8217; &#x2014; &hellip; &bogus; &#0;")).toBe(
    "A & B \u2019 \u2014 \u2026 &bogus; &#0;",
  )
})

test("htmlToText() keeps paragraphs and line breaks, and drops tags, comments and scripts", () => {
  expect(
    htmlToText(
      "<p>One &amp; <b>two</b>.</p><!-- hidden --><style>p {}</style><ul><li>Three<br/>four</li></ul><p>2 < 3, not &lt;b&gt;</p>",
    ),
  ).toBe("One & two.\n\nThree\nfour\n\n2 < 3, not <b>")
})
