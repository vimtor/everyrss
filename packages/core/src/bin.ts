#!/usr/bin/env node
import { main } from "./cli.ts"
import { createLocalEngine, createMcpServer, serve } from "./mcp.ts"

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === "mcp") {
  await serve(createMcpServer(createLocalEngine(process.env)), process.stdin, process.stdout)
} else {
  const result = await main(args, process.env)
  ;(result.code === 0 ? process.stdout : process.stderr).write(result.output)
  process.exitCode = result.code
}
