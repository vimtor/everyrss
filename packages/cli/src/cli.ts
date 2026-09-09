import { Cli, z } from "incur"
import { authenticate } from "./auth.ts"
import { createClient } from "./client.ts"
import { connection } from "./config.ts"

export function createCli() {
  const client = async () => createClient(await connection())
  return Cli.create("feedbrew", {
    version: "0.1.0",
    description: "Manage URLs and read generated feeds",
    update: false,
  })
    .command("auth", {
      description: "Save your feed server URL and API token",
      mcp: false,
      args: z.object({ token: z.string().optional().describe("API token; prompts when omitted") }),
      options: z.object({
        "base-url": z
          .string()
          .optional()
          .describe("Server URL (default: FEEDBREW_URL, saved URL, or http://localhost:8787)"),
      }),
      run: ({ args, options }) => authenticate(args.token, options["base-url"]),
    })
    .command("add", {
      description: "Register a URL and show its feeds",
      args: z.object({ url: z.string().url().describe("Source URL") }),
      run: async ({ args }) => (await client()).add(args.url),
    })
    .command("remove", {
      description: "Remove a registered URL by URL or ID",
      args: z.object({
        reference: z.string().describe("Registered URL, provider alias URL, or URL ID"),
      }),
      destructive: true,
      run: async ({ args }) => (await client()).remove(args.reference),
    })
    .command("list", {
      description: "List all individual and configured feeds",
      run: async () => (await client()).list(),
    })
    .command("get", {
      description: "Read feed information and items",
      args: z.object({ id: z.string().describe("Feed ID") }),
      options: z.object({
        limit: z.number().int().min(1).max(100).default(50).describe("Maximum items"),
      }),
      format: "json",
      run: async ({ args, options }) => (await client()).get(args.id, options.limit),
    })
    .command("api", {
      description: "Commands generated from the target server's OpenAPI contract",
      fetch: async (request) => (await client()).remote(request),
    })
    .command("request", {
      description: "Send an HTTP request with curl-style flags and a JSON body",
      fetch: async (request) => (await client()).remote(request),
    })
}

export async function runCli(argv: string[], options?: Cli.serve.Options) {
  const cli = createCli()
  const valueFlags = ["--format", "--filter-output", "--token-limit", "--token-offset"]
  const command = argv.find(
    (arg, index) => !arg.startsWith("-") && !valueFlags.includes(argv[index - 1] ?? ""),
  )
  // Incur loads mounted OpenAPI documents eagerly. Keep local commands usable offline.
  if (command === "api" || argv.some((arg) => ["--llms", "--llms-full", "--mcp"].includes(arg))) {
    try {
      const client = createClient(await connection())
      cli.command("api", {
        description: "Commands generated from the target server's OpenAPI contract",
        fetch: client.remote,
        openapi: await client.openapi(),
        openapiConfig: { security: false },
      })
    } catch (error) {
      cli.use(() => {
        throw error
      })
    }
  }
  await cli.serve(argv, options)
}
