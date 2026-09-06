import { expect, test } from "bun:test"
import { simplifySchema } from "../src/openapi.ts"

test("constraint folding preserves array limits and combines disjoint bounds", () => {
  expect(
    simplifySchema({
      type: "array",
      items: { type: "string", allOf: [{ minLength: 1 }, { maxLength: 64 }] },
      allOf: [{ maxItems: 50 }],
    }),
  ).toEqual({ type: "array", items: { type: "string", minLength: 1, maxLength: 64 }, maxItems: 50 })
})

test("overlapping constraints and structural clauses remain conjunctive", () => {
  expect(
    simplifySchema({
      type: "string",
      minLength: 1,
      allOf: [
        { minLength: 10 },
        { pattern: "abc" },
        { anyOf: [{ const: "abc" }, { const: "def" }] },
      ],
    }),
  ).toEqual({
    type: "string",
    minLength: 1,
    pattern: "abc",
    allOf: [{ minLength: 10 }, { anyOf: [{ const: "abc" }, { const: "def" }] }],
  })
})

test("literal example data is preserved", () => {
  const example = { allOf: [{ minimum: 1 }] }
  expect(simplifySchema({ type: "object", example })).toEqual({ type: "object", example })
})
