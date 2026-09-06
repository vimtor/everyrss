import { recommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"
import antiSlop from "./packages/tooling/anti-slop/index.ts"

export default defineConfig({
  extends: [recommended],
  ignorePatterns: [
    "**/node_modules/**",
    "**/.wrangler/**",
    "**/worker-configuration.d.ts",
    "packages/tooling/anti-slop/**",
  ],
  jsPlugins: [
    { name: "anti-slop", specifier: "./packages/tooling/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./packages/tooling/anti-slop/effect/index.ts" },
  ],
  rules: {
    ...Object.fromEntries(
      Object.keys(antiSlop.rules).map((rule) => [`anti-slop/${rule}`, "error"]),
    ),
    "anti-slop-effect/no-service-constructor-imports": "error",
  },
  overrides: [
    {
      files: [
        "packages/adapter/src/**",
        "packages/sdk/src/index.ts",
        "packages/cli/src/**",
        "**/test/**",
      ],
      rules: { "effecttsgo/async-function": "off" },
    },
    // Incur is a Promise-based application boundary using Bun/Node filesystem APIs.
    { files: ["packages/cli/**"], rules: { "effecttsgo/node-builtin-import": "off" } },
    // Bun's async matcher declarations return void; their promises still need awaiting.
    { files: ["**/test/**"], rules: { "typescript/await-thenable": "off" } },
  ],
})
