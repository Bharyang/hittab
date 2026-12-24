import { Option, Schema } from "effect"

declare const HITTAB_VERSION: string
declare const HITTAB_CHANNEL: string
declare const HITTAB_ARTIFACT: string
declare const HITTAB_RELEASE_HIGHLIGHTS: string

const version = typeof HITTAB_VERSION === "string" ? HITTAB_VERSION : "local"
const channel = typeof HITTAB_CHANNEL === "string" ? HITTAB_CHANNEL : "local"
const artifact = typeof HITTAB_ARTIFACT === "string" ? HITTAB_ARTIFACT : "cli"
// Stable release builds embed the release notes' Highlights; every other build has none.
const highlights =
  typeof HITTAB_RELEASE_HIGHLIGHTS === "string"
    ? Option.getOrElse(
        Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ title: Schema.String, body: Schema.String }))),
        )(HITTAB_RELEASE_HIGHLIGHTS),
        () => [],
      )
    : []

export {
  version as HITTAB_VERSION,
  channel as HITTAB_CHANNEL,
  artifact as HITTAB_ARTIFACT,
  highlights as HITTAB_HIGHLIGHTS,
}
export const HITTAB_LOCAL = channel === "local"
