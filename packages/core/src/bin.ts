#!/usr/bin/env node
import { main } from "./cli.ts"

const result = await main(process.argv.slice(2), process.env)
const out = result.code === 0 ? process.stdout : process.stderr
// A reader that stops early, like `| head -1`, closes the pipe; that isn't an error.
out.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error
})
out.write(result.output)
process.exitCode = result.code
