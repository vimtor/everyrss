import { recommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"

export default defineConfig({
  extends: [recommended],
  ignorePatterns: [
    "**/node_modules/**",
    "**/.wrangler/**",
    "**/worker-configuration.d.ts",
    "packages/worker/landing/**",
  ],
  overrides: [
    // Workers and the CLI are Promise-based application boundaries.
    {
      files: ["packages/worker/src/index.ts", "packages/cli/src/**", "**/test/**"],
      rules: { "effecttsgo/async-function": "off" },
    },
    { files: ["packages/cli/**"], rules: { "effecttsgo/node-builtin-import": "off" } },
    // The platform's fetch, so Workers don't build an HttpClient layer per request.
    {
      files: ["packages/core/src/http.ts"],
      rules: { "effecttsgo/async-function": "off", "effecttsgo/global-fetch-in-effect": "off" },
    },
    // Bun's async matcher declarations return void; their promises still need awaiting.
    { files: ["**/test/**"], rules: { "typescript/await-thenable": "off" } },
  ],
})
