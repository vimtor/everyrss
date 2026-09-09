import { toCloudflare } from "@feedbrew/adapter/cloudflare"
import { config } from "./config.ts"

export default toCloudflare(config)
