import { isCancel, password, text } from "@clack/prompts"
import { Schema } from "effect"
import { Errors } from "incur"
import { createClient } from "./client.ts"
import { Config, configPath, defaultUrl, readConfig, serverUrl, writeConfig } from "./config.ts"

function answer(value: string | symbol) {
  if (isCancel(value))
    throw new Errors.IncurError({
      code: "CANCELLED",
      message: "Authentication cancelled.",
      exitCode: 130,
    })
  return value
}

export async function authenticate(token?: string, baseUrl?: string) {
  if (token === undefined && !process.stdin.isTTY)
    throw new Errors.IncurError({
      code: "TOKEN_REQUIRED",
      message: "Pass an API token: feedbrew auth <token> [--base-url URL].",
    })
  let configuredUrl = baseUrl ?? Bun.env.FEEDBREW_URL
  if (configuredUrl === undefined) {
    try {
      configuredUrl = (await readConfig())?.url
    } catch (error) {
      // auth can replace malformed config after verifying new credentials.
      if (!(error instanceof Errors.IncurError) || error.code !== "INVALID_CONFIG") throw error
    }
  }
  let url = serverUrl(configuredUrl ?? defaultUrl)
  if (token === undefined && baseUrl === undefined)
    url = serverUrl(
      answer(
        await text({
          message: "Feed server URL",
          initialValue: url,
          output: process.stderr,
          validate: (value) => {
            try {
              serverUrl(value ?? "")
              return undefined
            } catch {
              return "Enter an HTTP(S) server URL without credentials, query parameters, or a fragment."
            }
          },
        }),
      ),
    )
  const apiKey =
    token ??
    answer(
      await password({
        message: "API token",
        output: process.stderr,
        validate: (value) => (value?.trim() ? undefined : "Enter an API token."),
      }),
    )
  if (!Schema.is(Config.fields.apiKey)(apiKey) || !apiKey.trim())
    throw new Errors.IncurError({
      code: "INVALID_TOKEN",
      message: "Enter a nonempty API token without line breaks.",
    })
  const config = { url, apiKey }
  await createClient(config).verify()
  const path = configPath()
  await writeConfig(config, path)
  return { url, config: path }
}
