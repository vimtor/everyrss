#!/usr/bin/env node
import { main } from "./index.ts"

const result = await main(process.argv.slice(2), process.env)
;(result.code === 0 ? process.stdout : process.stderr).write(result.output)
process.exitCode = result.code
