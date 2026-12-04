// Builds the npm packages into packages/*/dist and publishes them with `--publish`.
// The workspace imports TypeScript sources; the published packages ship JavaScript and types.
import { $ } from "bun"

const root = new URL("..", import.meta.url).pathname
const publish = process.argv.includes("--publish")
const core = await Bun.file(`${root}packages/core/package.json`).json()

const built = (path: string) => path.replace(/^\.\/src\//, "./").replace(/\.ts$/, "")

for (const name of ["core", "cli"]) {
  const dir = `${root}packages/${name}`
  await $`rm -rf ${dir}/dist`
  await $`bunx tsc -p ${dir}/tsconfig.build.json`
  const manifest = await Bun.file(`${dir}/package.json`).json()
  if (manifest.exports)
    manifest.exports = Object.fromEntries(
      Object.entries(manifest.exports as Record<string, string>).map(([key, path]) => [
        key,
        { types: `${built(path)}.d.ts`, default: `${built(path)}.js` },
      ]),
    )
  if (manifest.bin)
    manifest.bin = Object.fromEntries(
      Object.entries(manifest.bin as Record<string, string>).map(([key, path]) => [
        key,
        `${built(path)}.js`,
      ]),
    )
  for (const [dependency, version] of Object.entries(manifest.dependencies ?? {}))
    if (version === "workspace:*") manifest.dependencies[dependency] = core.version
  manifest.engines = { node: ">=20" }
  await Bun.write(`${dir}/dist/package.json`, `${JSON.stringify(manifest, null, 2)}\n`)
  await $`cp ${root}README.md ${root}LICENSE ${dir}/dist/`
  if (publish) await $`npm publish --access public`.cwd(`${dir}/dist`)
  else await $`npm pack --dry-run`.cwd(`${dir}/dist`).quiet()
}
