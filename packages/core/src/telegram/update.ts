export * as TelegramUpdate from "./update.js"

import { Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"

/** Names the newest version. The desktop app reads it too (`features/updater/src/config.rs`). */
const FEED = "https://github.com/Bharyang/hittab/releases/latest/download/hittab-update.json"
const Feed = Schema.Struct({ release: Schema.Struct({ version: Schema.String }) })

/** The desktop app that hears this command puts the newest version in place (`surfaces/updater.rs`). */
export const COMMAND = "app.update"

/** A release as one number, to compare. A build from source has none. */
const rank = (version: string) => {
  const parts = version.match(/^(\d{1,4})\.(\d{1,3})\.(\d{1,3})$/)
  return parts ? Number(parts[1]) * 1_000_000 + Number(parts[2]) * 1_000 + Number(parts[3]) : undefined
}

export const isNewer = (version: string, than: string) => {
  const [next, now] = [rank(version), rank(than)]
  return next !== undefined && now !== undefined && next > now
}

/** The newest version of HitTab, or nothing when it can't be looked up. */
export const newest = (http: HttpClient.HttpClient) =>
  HttpClient.withScope(HttpClient.filterStatusOk(http))
    .get(FEED)
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Feed)),
      Effect.scoped,
      Effect.timeout("20 seconds"),
      Effect.option,
      Effect.map((feed) => Option.getOrUndefined(feed)?.release.version),
    )
