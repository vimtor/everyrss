import { recommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"

export default defineConfig({
  extends: [recommended],
  ignorePatterns: ["**/node_modules/**", "**/.wrangler/**", "**/worker-configuration.d.ts"],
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
