import { recommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"

export default defineConfig({
  extends: [recommended],
  ignorePatterns: [
    "**/node_modules/**",
    "**/.next/**",
    "**/.wrangler/**",
    "**/next-env.d.ts",
    "**/worker-configuration.d.ts",
    // Deno's globals and npm: specifiers; `deno check` type-checks it.
    "examples/deno/**",
  ],
  overrides: [
    // Workers, the CLI and the MCP server are Promise-based application boundaries.
    {
      files: [
        "packages/web/src/index.ts",
        "packages/core/src/cli.ts",
        "packages/core/src/bin.ts",
        "packages/core/src/mcp.ts",
        // The Promise API and the Fetch handler are boundaries for code that doesn't use Effect.
        "packages/core/src/index.ts",
        "packages/core/src/server.ts",
        "**/test/**",
      ],
      rules: { "effecttsgo/async-function": "off" },
    },
    { files: ["packages/core/src/cli.ts"], rules: { "effecttsgo/node-builtin-import": "off" } },
    // Examples are Promise-based apps: they read the environment and use async components.
    {
      files: ["examples/**"],
      rules: { "effecttsgo/async-function": "off", "effecttsgo/process-env": "off" },
    },
    // Workers Logs reads console output.
    { files: ["packages/web/src/index.ts"], rules: { "effecttsgo/global-console": "off" } },
    // The Node example is plain node:http, without Effect.
    {
      files: ["examples/node/index.js"],
      rules: {
        "effecttsgo/async-function": "off",
        "effecttsgo/global-console": "off",
        "effecttsgo/node-builtin-import": "off",
        "effecttsgo/process-env": "off",
      },
    },
    // The platform's fetch, so Workers don't build an HttpClient layer per request.
    {
      files: ["packages/core/src/http.ts"],
      rules: { "effecttsgo/async-function": "off", "effecttsgo/global-fetch-in-effect": "off" },
    },
    // Bun's async matcher declarations return void; their promises still need awaiting.
    { files: ["**/test/**"], rules: { "typescript/await-thenable": "off" } },
  ],
})
