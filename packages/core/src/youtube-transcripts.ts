import { Effect, Schema } from "effect"
import { stepPlugin } from "./plugin-core.ts"
import type { PluginContext, Step } from "./plugin-core.ts"
import { pageHeaders } from "./youtube-shared.ts"

// The transcript follows the item's own description under this heading.
const heading = "Transcript"
// Characters a transcript line gathers before the next one starts with its timestamp.
const lineLength = 200
// The watch page normally names the client version; this one is old enough to be accepted.
const fallbackClientVersion = "2.20240101.00.00"

const CaptionTrack = Schema.Struct({
  languageCode: Schema.String,
  kind: Schema.optionalKey(Schema.String),
})
const CaptionTracks = Schema.fromJsonString(Schema.Array(CaptionTrack))
const Panel = Schema.fromJsonString(Schema.Json)
const PanelRequest = Schema.fromJsonString(
  Schema.Struct({
    context: Schema.Struct({
      client: Schema.Struct({
        clientName: Schema.String,
        clientVersion: Schema.String,
        hl: Schema.String,
      }),
    }),
    panelId: Schema.String,
    params: Schema.String,
  }),
)
const encodePanelRequest = Schema.encodeSync(PanelRequest)
const ViewSegment = Schema.Struct({
  simpleText: Schema.String,
  timestamp: Schema.optionalKey(Schema.String),
})
const LegacySegment = Schema.Struct({
  snippet: Schema.Struct({ runs: Schema.Array(Schema.Struct({ text: Schema.String })) }),
  startTimeText: Schema.optionalKey(Schema.Struct({ simpleText: Schema.String })),
})
const Video = Schema.Struct({ youtube: Schema.Struct({ videoId: Schema.String }) })

interface Segment {
  readonly simpleText: string
  readonly timestamp?: string
}

/** The JSON value after `"key":` in a page, arrays and objects included. */
function jsonAt(page: string, key: string) {
  const at = page.indexOf(`"${key}":`)
  if (at < 0) return undefined
  const start = at + key.length + 3
  const open = page[start]
  if (open !== "[" && open !== "{") return undefined
  let depth = 0
  let inString = false
  for (let index = start; index < page.length; index++) {
    const char = page[index]
    if (inString) {
      if (char === "\\") index++
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === "[" || char === "{") depth++
    else if (char === "]" || char === "}") {
      depth--
      if (depth === 0) return page.slice(start, index + 1)
    }
  }
  return undefined
}

/** A language code without its region, so pt and pt-BR are the same language. */
const primary = (language: string) => language.split("-")[0]

/** The track in the language the video is spoken in, preferring its own captions over auto-generated. */
function originalTrack(page: string) {
  const tracks = Schema.decodeOption(CaptionTracks)(jsonAt(page, "captionTracks") ?? "")
  if (tracks._tag === "None" || tracks.value.length === 0) return undefined
  // Auto-generated captions name the language the video is spoken in. The page's default track
  // follows the page's own language instead, so on a translated video it can name another one.
  const auto = tracks.value.find((track) => track.kind === "asr")
  if (auto !== undefined)
    return (
      tracks.value.find(
        (track) =>
          track.kind !== "asr" && primary(track.languageCode) === primary(auto.languageCode),
      ) ?? auto
    )
  const index = /"defaultCaptionTrackIndex":(\d+)/.exec(page)?.[1]
  return (index === undefined ? undefined : tracks.value[Number(index)]) ?? tracks.value[0]
}

const clientVersion = (page: string) =>
  /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(page)?.[1] ?? fallbackClientVersion

/** `get_panel` params: protobuf `{1: videoId, 3: 1}` inside field 149, in base64. */
const transcriptParams = (video: string) => {
  const inner = [0x0a, video.length]
  for (let index = 0; index < video.length; index++) inner.push(video.charCodeAt(index))
  inner.push(0x18, 0x01)
  return btoa(String.fromCharCode(0xaa, 0x09, inner.length, ...inner))
}

/** Transcript pieces in the order they appear, from either of YouTube's segment shapes. */
function segments(node: unknown, found: Segment[] = []): Segment[] {
  if (Array.isArray(node)) {
    for (const child of node) segments(child, found)
    return found
  }
  if (node === null || typeof node !== "object") return found
  const record = node as Record<string, unknown>
  const view = Schema.decodeUnknownOption(ViewSegment)(record.transcriptSegmentViewModel)
  if (view._tag === "Some") found.push(view.value)
  const legacy = Schema.decodeUnknownOption(LegacySegment)(record.transcriptSegmentRenderer)
  if (legacy._tag === "Some") {
    const simpleText = legacy.value.snippet.runs.map((run) => run.text).join("")
    const timestamp = legacy.value.startTimeText?.simpleText
    found.push(timestamp === undefined ? { simpleText } : { simpleText, timestamp })
  }
  for (const value of Object.values(record)) segments(value, found)
  return found
}

/** Lines of gathered segments, each with the timestamp it starts at. */
function lines(found: readonly Segment[]) {
  const output: string[] = []
  let line = ""
  let timestamp = ""
  for (const segment of found) {
    const text = segment.simpleText.replace(/\s+/g, " ").trim()
    if (text === "") continue
    if (line === "") timestamp = segment.timestamp ?? ""
    line = line === "" ? text : `${line} ${text}`
    if (line.length >= lineLength) {
      output.push(timestamp === "" ? line : `${timestamp} ${line}`)
      line = ""
    }
  }
  if (line !== "") output.push(timestamp === "" ? line : `${timestamp} ${line}`)
  return output.join("\n")
}

const transcript = (video: string, context: PluginContext) =>
  Effect.gen(function* () {
    const page = yield* context.http.get(
      `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`,
      pageHeaders,
    )
    const html = page.status === 200 ? page.text : ""
    const track = originalTrack(html)
    // No caption tracks means there is nothing for the panel to answer with.
    if (track === undefined) return []
    const panel = yield* context.http.post(
      "https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false",
      encodePanelRequest({
        context: {
          client: {
            clientName: "WEB",
            clientVersion: clientVersion(html),
            hl: track.languageCode,
          },
        },
        panelId: "PAmodern_transcript_view",
        params: transcriptParams(video),
      }),
      { "content-type": "application/json", origin: "https://www.youtube.com", ...pageHeaders },
    )
    if (panel.status !== 200) return []
    const decoded = Schema.decodeOption(Panel)(panel.text)
    return decoded._tag === "Some" ? segments(decoded.value) : []
  })

/** An item's own description and the transcript `transcripts()` added under it, if any. */
export function splitTranscript(text: string) {
  if (text.startsWith(`${heading}\n`))
    return { description: "", transcript: text.slice(heading.length + 1) }
  // Transcript lines never hold a blank line, so the last heading is the one this step added.
  const at = text.lastIndexOf(`\n\n${heading}\n`)
  if (at < 0) return { description: text, transcript: undefined }
  return { description: text.slice(0, at), transcript: text.slice(at + heading.length + 3) }
}

const apply: Step["apply"] = (item, _source, context) =>
  Effect.gen(function* () {
    const video = Schema.decodeUnknownOption(Video)(item.metadata)
    if (video._tag === "None") return item
    const found = yield* transcript(video.value.youtube.videoId, context).pipe(
      // A video without captions, or YouTube refusing, leaves the item as it was.
      Effect.orElseSucceed((): readonly Segment[] => []),
    )
    const body = lines(found)
    if (body === "") return item
    const description = item.description.trim()
    return {
      ...item,
      description:
        description === "" ? `${heading}\n${body}` : `${description}\n\n${heading}\n${body}`,
    }
  })

export interface TranscriptsOptions {
  /** Milliseconds a saved transcript stays fresh before fetching it again. Default: until its version changes. */
  readonly freshFor?: number
}

/**
 * Adds each YouTube video's transcript to its item's content, preferring the video's own captions
 * over auto-generated ones. One or two requests per video, saved so each runs once.
 */
export const transcripts = (options: TranscriptsOptions = {}) =>
  stepPlugin(
    "transform",
    {
      id: "youtube-transcripts",
      version: "1",
      ...(options.freshFor === undefined ? {} : { freshFor: options.freshFor }),
      appliesTo: (source) => source.provider === "youtube",
    },
    apply,
  )
