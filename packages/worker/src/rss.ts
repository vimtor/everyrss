import { rss as defaultRss } from "@myfeed/plugin/rss"
import type { Plugin } from "myfeed"

export function rss() {
  const plugin = defaultRss()
  const renderer = plugin.renderers[0]
  // Temporary Matter experiment: floor only Lourlo's RSS build date at 2026-09-09T08:32:52Z.
  const buildDate = 1788942772000
  const revision = `${plugin.version}:lourlo-build-date:${buildDate}`
  return {
    ...plugin,
    version: revision,
    renderers: [
      {
        ...renderer,
        revision,
        render: (document, selfUrl) =>
          renderer.render(
            document.id === "ztanLF8Y6Dyavg7JNTd4c"
              ? {
                  ...document,
                  items: document.items.map((item) => ({
                    ...item,
                    updatedAt: Math.max(item.updatedAt, buildDate),
                  })),
                }
              : document,
            selfUrl,
          ),
      },
    ],
  } satisfies Plugin
}
