import type { Item } from "../src/schema.ts"

export { fakeHttp, reply } from "../src/testing.ts"

export const channelId = "UCYO_jab_esuFRV4b17AJtAw"

export const playlistId = "PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab"

export const channelPage = `<html><head>
<meta property="og:title" content="3Blue1Brown &amp; Friends">
<meta property="og:image" content="https://yt3.example/logo.jpg">
<link rel="canonical" href="https://www.youtube.com/channel/${channelId}">
<script type="application/ld+json">{"@type":"Person","sameAs":["https://www.3blue1brown.com/","https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc","https://www.youtube.com/@3b1bclips","http://insecure.example/"]}</script>
</head></html>`

interface PlaylistEntry {
  readonly id: string
  readonly day: number
  readonly kind?: "short" | "live"
}

const entryUrl = ({ id, kind }: PlaylistEntry) =>
  kind === "short"
    ? `https://www.youtube.com/shorts/${id}`
    : kind === "live"
      ? `https://www.youtube.com/live/${id}`
      : `https://www.youtube.com/watch?v=${id}`

export const playlist = (
  entries: readonly PlaylistEntry[],
  title = "Videos",
) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>${title}</title>
  ${entries
    .map(
      (entry) => `<entry>
    <yt:videoId>${entry.id}</yt:videoId>
    <title>${entry.id} &amp; more</title>
    <link rel="alternate" href="${entryUrl(entry)}"/>
    <published>2026-11-${String(entry.day).padStart(2, "0")}T12:00:00+00:00</published>
    <author><name>3Blue1Brown</name></author>
    <media:group><media:description>First line\n\nSecond paragraph</media:description><media:thumbnail url="https://i.ytimg.com/vi/${entry.id}/hq.jpg"/></media:group>
  </entry>`,
    )
    .join("\n")}
</feed>`

export const playlistPage = (title: string) => `<html><head>
<meta property="og:title" content="${title}">
<meta property="og:url" content="http://www.youtube.com/playlist?list=${playlistId}">
<meta property="og:image" content="https://i9.ytimg.com/s_p/${playlistId}/landscape_sddefault.jpg?sig=abc&amp;rs=xyz">
</head></html>`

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
