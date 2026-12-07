import { Effect } from "effect"
import type { Http, HttpReply } from "../src/http.ts"
import type { Item } from "../src/schema.ts"

export type Route = (
  url: URL,
  request: { method: string; body?: string; headers: Record<string, string> },
) => HttpReply | undefined

export const reply = (
  text: string,
  status = 200,
  headers: Record<string, string> = {},
): HttpReply => ({
  status,
  url: "",
  headers,
  text,
})

/** HTTP that answers from routes and records every request. */
export function fakeHttp(route: Route) {
  const requests: string[] = []
  const answer = (url: string, method: string, headers: Record<string, string>, body?: string) =>
    Effect.sync(() => {
      requests.push(`${method} ${url}`)
      const request = body === undefined ? { method, headers } : { method, headers, body }
      return route(new URL(url), request) ?? reply("", 404)
    })
  const http: Http = {
    get: (url, headers = {}) => answer(url, "GET", { ...headers }),
    post: (url, body, headers = {}) => answer(url, "POST", { ...headers }, body),
  }
  return { http, requests }
}

export const channelId = "UCYO_jab_esuFRV4b17AJtAw"

export const channelPage = `<html><head>
<meta property="og:title" content="3Blue1Brown &amp; Friends">
<meta property="og:image" content="https://yt3.example/logo.jpg">
<link rel="canonical" href="https://www.youtube.com/channel/${channelId}">
<script type="application/ld+json">{"@type":"Person","sameAs":["https://www.3blue1brown.com/","https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc","https://www.youtube.com/@3b1bclips","http://insecure.example/"]}</script>
</head></html>`

export const playlist = (entries: readonly { id: string; day: number }[]) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Videos</title>
  ${entries
    .map(
      ({ id, day }) => `<entry>
    <yt:videoId>${id}</yt:videoId>
    <title>${id} &amp; more</title>
    <published>2026-11-${String(day).padStart(2, "0")}T12:00:00+00:00</published>
    <author><name>3Blue1Brown</name></author>
    <media:group><media:description>First line\n\nSecond paragraph</media:description><media:thumbnail url="https://i.ytimg.com/vi/${id}/hq.jpg"/></media:group>
  </entry>`,
    )
    .join("\n")}
</feed>`

export const transcriptVideo = "aircAruvnKk"

export interface TranscriptTrack {
  readonly language: string
  readonly kind?: "asr"
}

/** A watch page trimmed to what transcripts read: its client version and caption tracks. */
export const transcriptPage = (
  options: {
    readonly tracks?: readonly TranscriptTrack[]
    /** Which caption track the page marks as default. Null leaves it unmarked. */
    readonly defaultTrack?: number | null
  } = {},
) => {
  const tracks = options.tracks ?? [
    { language: "en" },
    { language: "en", kind: "asr" },
    { language: "es" },
  ]
  const preferred = tracks.findIndex((track) => track.kind !== "asr")
  const player = {
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: tracks.map((track) => ({
          baseUrl: `https://www.youtube.com/api/timedtext?v=${transcriptVideo}&lang=${track.language}${track.kind === "asr" ? "&kind=asr" : ""}`,
          name: { simpleText: track.language },
          vssId: track.kind === "asr" ? `a.${track.language}` : `.${track.language}`,
          languageCode: track.language,
          ...(track.kind === "asr" ? { kind: "asr" } : {}),
          isTranslatable: true,
        })),
        audioTracks: [
          {
            captionTrackIndices: tracks.map((_, index) => index),
            ...(options.defaultTrack === null
              ? {}
              : { defaultCaptionTrackIndex: options.defaultTrack ?? Math.max(0, preferred) }),
          },
        ],
        defaultAudioTrackIndex: 0,
      },
    },
  }
  return `<html><head><script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>
<script>var ytcfg = ${JSON.stringify({ INNERTUBE_CLIENT_VERSION: "2.20261203.03.00" })};</script></head></html>`
}

export interface TranscriptSegment {
  readonly text: string
  readonly timestamp?: string
}

/** A transcript panel trimmed to a few segments, keeping the shape YouTube answers with. */
export const transcriptPanel = (segments: readonly TranscriptSegment[]) =>
  JSON.stringify({
    responseContext: { visitorData: "fixture", serviceTrackingParams: [] },
    content: {
      engagementPanelSectionListRenderer: {
        header: {
          engagementPanelTitleHeaderRenderer: { title: { runs: [{ text: "Transcript" }] } },
        },
        content: {
          sectionListRenderer: {
            contents:
              segments.length === 0
                ? []
                : [
                    {
                      itemSectionRenderer: {
                        contents: [
                          // Chapters share the panel with the transcript, and aren't part of it.
                          {
                            macroMarkersPanelItemViewModel: {
                              item: {
                                timelineChapterViewModel: {
                                  title: "Chapter 1: Introduction example",
                                  style: "TIMELINE_VIEW_STYLE_MODERN",
                                  index: 0,
                                },
                              },
                              index: 0,
                              panelId: "PAmodern_transcript_view",
                            },
                          },
                          ...segments.map((segment, index) => ({
                            macroMarkersPanelItemViewModel: {
                              item: {
                                timelineItemViewModel: {
                                  timestamp: segment.timestamp ?? "0:04",
                                  contentItems: [
                                    {
                                      transcriptSegmentViewModel: {
                                        simpleText: segment.text,
                                        style: "TIMELINE_VIEW_STYLE_MODERN_INLINE_TIMESTAMPS",
                                        timestamp: segment.timestamp ?? "0:04",
                                        timestampUtf16Length: (segment.timestamp ?? "0:04").length,
                                        textUtf16Length: segment.text.length,
                                        accessibilityHint:
                                          "Double tap to skip to this point in the video.",
                                        lightThemeColorPalette: {
                                          additiveBackground: 556648929,
                                          textSecondary: 4279403670,
                                        },
                                        darkThemeColorPalette: {
                                          additiveBackground: 724421089,
                                          textSecondary: 4287948788,
                                        },
                                        timestampA11yLabel: "4 seconds",
                                      },
                                    },
                                  ],
                                  style: "TIMELINE_VIEW_STYLE_MODERN",
                                },
                              },
                              index: index + 1,
                              panelId: "PAmodern_transcript_view",
                            },
                          })),
                        ],
                      },
                    },
                  ],
          },
        },
        identifier: { tag: "PAmodern_transcript_view" },
      },
    },
    trackingParams: "CAEQ040EIhMI",
  })

/** The panel shape older clients answered with, still read for its segments. */
export const legacyTranscriptPanel = (segments: readonly TranscriptSegment[]) =>
  JSON.stringify({
    content: {
      engagementPanelSectionListRenderer: {
        content: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: segments.map((segment) => ({
                    transcriptSegmentRenderer: {
                      startMs: "4000",
                      endMs: "8000",
                      snippet: { runs: [{ text: segment.text }] },
                      startTimeText: { simpleText: segment.timestamp ?? "0:04" },
                    },
                  })),
                },
              },
            ],
          },
        },
      },
    },
  })

export const item = (key: string, publishedAt: number, extra: Partial<Item> = {}): Item => ({
  key,
  url: `https://example.com/${key}`,
  title: key,
  description: "",
  author: "Author",
  publishedAt,
  duration: null,
  image: null,
  kind: "video",
  metadata: {},
  ...extra,
})
