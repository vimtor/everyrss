import { Schema } from "effect"
import { JsonObject } from "@feedbrew/core"

const constraints = new Set([
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "pattern",
  "uniqueItems",
])
const literals = new Set(["example", "examples", "default", "const", "enum"])
const isObject = Schema.is(JsonObject)
const isClauses = Schema.is(Schema.Array(JsonObject))

/** Fold disjoint scalar constraints so OpenAPI clients recognize arrays and numbers directly. */
export function simplifySchema(document: JsonObject): JsonObject {
  const visit = (value: Schema.Json): Schema.Json => {
    if (Array.isArray(value)) return value.map(visit)
    return isObject(value) ? simplifySchema(value) : value
  }
  const result = Object.fromEntries(
    Object.entries(document).map(([key, value]) => [
      key,
      literals.has(key) || key.startsWith("x-") ? value : visit(value),
    ]),
  )
  if (!isClauses(result.allOf)) return result
  const remaining: JsonObject[] = []
  for (const clause of result.allOf) {
    if (Object.keys(clause).every((key) => constraints.has(key) && !(key in result)))
      Object.assign(result, clause)
    else remaining.push(clause)
  }
  if (remaining.length === 0) delete result.allOf
  else result.allOf = remaining
  return result
}
