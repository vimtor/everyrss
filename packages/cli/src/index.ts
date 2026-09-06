#!/usr/bin/env bun
import { Cli, Fetch } from "incur"

const headers = new Headers()
const password = Bun.env.MYFEED_PASSWORD
const key = Bun.env.MYFEED_API_KEY
if (key !== undefined) {
  const header = Bun.env.MYFEED_API_KEY_HEADER ?? "authorization"
  const scheme =
    Bun.env.MYFEED_API_KEY_SCHEME ?? (header.toLowerCase() === "authorization" ? "Bearer" : "")
  headers.set(header, scheme === "" ? key : `${scheme} ${key}`)
} else if (password !== undefined) {
  const bytes = new TextEncoder().encode(`${Bun.env.MYFEED_USERNAME ?? "admin"}:${password}`)
  headers.set("authorization", `Basic ${btoa(String.fromCharCode(...bytes))}`)
}
const remote = Fetch.fromRequest(Bun.env.MYFEED_URL ?? "http://localhost:8787", { headers })

await Cli.create("myfeed", {
  version: "0.1.0",
  description: "Register URLs and discover generated feeds",
  update: false,
})
  .command("api", {
    description: "Commands generated from the target server's OpenAPI contract",
    fetch: remote,
    openapi: "/openapi.json",
  })
  .command("request", {
    description: "Send an HTTP request with curl-style flags and a JSON body",
    fetch: remote,
  })
  .serve()
