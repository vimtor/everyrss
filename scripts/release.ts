// Builds the everyrss npm package into packages/core/dist and publishes it with `--publish`.
// The workspace imports TypeScript sources; the published package ships JavaScript and types.
import { $ } from "bun"

const dir = new URL("../packages/core", import.meta.url).pathname
const publish = process.argv.includes("--publish")
const built = (path: string) => path.replace(/\.ts$/, "")
const rewrite = <A>(paths: Record<string, string>, to: (path: string) => A) =>
  Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, to(path)]))

await $`rm -rf ${dir}/dist`
await $`bunx tsc -p ${dir}/tsconfig.build.json`
const manifest = await Bun.file(`${dir}/package.json`).json()
manifest.exports = rewrite(manifest.exports, (path) => ({
  types: `${built(path)}.d.ts`,
  default: `${built(path)}.js`,
}))
// npm drops bin paths that start with ./ when publishing.
manifest.bin = rewrite(manifest.bin, (path) => `${built(path).slice(2)}.js`)
// JSON imports with `with { type: "json" }` need Node 20.10.
manifest.engines = { node: ">=20.10" }
await Bun.write(`${dir}/dist/package.json`, `${JSON.stringify(manifest, null, 2)}\n`)
await $`cp ${dir}/../../README.md ${dir}/../../LICENSE ${dir}/dist/`
if (publish) await $`npm publish --access public`.cwd(`${dir}/dist`)
else await $`npm pack --dry-run`.cwd(`${dir}/dist`)
