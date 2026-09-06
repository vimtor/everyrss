#!/usr/bin/env bun
import { runCli } from "./cli.ts"

await runCli(Bun.argv.slice(2))
