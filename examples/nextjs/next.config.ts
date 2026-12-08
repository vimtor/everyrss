import type { NextConfig } from "next"

const config: NextConfig = {
  // everyrss ships TypeScript, so Next compiles it along with the app.
  transpilePackages: ["everyrss"],
}

export default config
