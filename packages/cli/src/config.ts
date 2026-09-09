import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Schema } from "effect"
import { Errors } from "incur"

export const defaultUrl = "http://localhost:8787"
export const Config = Schema.Struct({
  url: Schema.String,
  apiKey: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^[^\r\n]+$/)),
})
export type Config = typeof Config.Type

export function configPath() {
  return join(Bun.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "feedbrew", "config.json")
}

export function serverUrl(value: string): string {
  try {
    const url = new URL(value.trim())
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid server URL")
    return url.toString().replace(/\/+$/, "")
  } catch {
    throw new Errors.IncurError({
      code: "INVALID_URL",
      message: "Enter an HTTP(S) server URL without credentials, query parameters, or a fragment.",
    })
  }
}

function decodeConfig(value: Config): Config {
  try {
    const config = Schema.decodeSync(Config)(value)
    if (!config.apiKey.trim()) throw new Error("Empty API token")
    return { ...config, url: serverUrl(config.url) }
  } catch {
    throw new Errors.IncurError({
      code: "INVALID_CONFIG",
      message:
        "Invalid FeedBrew configuration. Run feedbrew auth to save a server URL and API token.",
    })
  }
}

export async function readConfig(path = configPath()): Promise<Config | undefined> {
  let content: string
  try {
    content = await readFile(path, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw new Errors.IncurError({ code: "CONFIG_READ_FAILED", message: `Could not read ${path}.` })
  }
  try {
    return decodeConfig(Schema.decodeSync(Schema.fromJsonString(Config))(content))
  } catch {
    throw new Errors.IncurError({
      code: "INVALID_CONFIG",
      message: `Invalid configuration in ${path}. Run feedbrew auth to replace it.`,
    })
  }
}

export async function writeConfig(config: Config, path = configPath()) {
  const parsed = decodeConfig(config)
  const directory = dirname(path)
  let temporary: string | undefined
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    temporary = await mkdtemp(join(directory, ".config-"))
    const file = join(temporary, "config.json")
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600 })
    await rename(file, path)
  } catch {
    throw new Errors.IncurError({ code: "CONFIG_WRITE_FAILED", message: `Could not save ${path}.` })
  } finally {
    if (temporary !== undefined) await rm(temporary, { recursive: true, force: true })
  }
}

export async function connection(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  path = configPath(),
) {
  const saved =
    env.FEEDBREW_URL !== undefined && env.FEEDBREW_API_KEY !== undefined
      ? undefined
      : await readConfig(path)
  const apiKey = env.FEEDBREW_API_KEY ?? saved?.apiKey
  if (apiKey === undefined)
    throw new Errors.IncurError({
      code: "NOT_AUTHENTICATED",
      message: "No API token configured. Run feedbrew auth.",
    })
  return decodeConfig({ url: env.FEEDBREW_URL ?? saved?.url ?? defaultUrl, apiKey })
}
