import { recommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"
import antiSlop from "./tooling/anti-slop/index.ts"

export default defineConfig({
  extends: [recommended],
  ignorePatterns: [
    "**/node_modules/**",
    "**/.wrangler/**",
    "**/worker-configuration.d.ts",
    "tooling/anti-slop/**",
  ],
  // Vendored from dmmulroy/anti-slop: rules that reject low-evidence patterns.
  jsPlugins: [
    { name: "anti-slop", specifier: "./tooling/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tooling/anti-slop/effect/index.ts" },
  ],
  rules: {
    ...Object.fromEntries(
      Object.keys(antiSlop.rules).map((rule) => [`anti-slop/${rule}`, "error"]),
    ),
    "anti-slop-effect/no-service-constructor-imports": "error",
  },
  overrides: [
    // Workers and the CLI are Promise-based application boundaries.
    {
      files: [
        "packages/worker/src/index.ts",
        "packages/core/src/cli.ts",
        "packages/core/src/bin.ts",
        "**/test/**",
      ],
      rules: { "effecttsgo/async-function": "off" },
    },
    { files: ["packages/core/src/cli.ts"], rules: { "effecttsgo/node-builtin-import": "off" } },
    // Workers Logs reads console output.
    { files: ["packages/worker/src/index.ts"], rules: { "effecttsgo/global-console": "off" } },
    // The platform's fetch, so Workers don't build an HttpClient layer per request.
    {
      files: ["packages/core/src/http.ts"],
      rules: { "effecttsgo/async-function": "off", "effecttsgo/global-fetch-in-effect": "off" },
    },
    // Bun's async matcher declarations return void; their promises still need awaiting.
    { files: ["**/test/**"], rules: { "typescript/await-thenable": "off" } },
  ],
})
