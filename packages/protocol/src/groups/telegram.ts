import { Telegram } from "@hittab/schema/telegram"
import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.telegram.${identifier}`,
    summary,
    description: `${description} Experimental: may change without compatibility guarantees.`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })
const success = Schema.Struct({ data: Telegram.Info })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const TelegramEndpoints = [
  HttpApiEndpoint.get("telegram.get", "/api/experimental/telegram", { success }).annotateMerge(
    annotations("get", "Get the Telegram connection", "Whether this computer can be used from Telegram, and by whom."),
  ),
  HttpApiEndpoint.get("telegram.changed", "/api/experimental/telegram/changed", { success }).annotateMerge(
    annotations(
      "changed",
      "Wait for the Telegram connection to change",
      "Answers once the connection changes, or after 20 seconds with what it is.",
    ),
  ),
  HttpApiEndpoint.post("telegram.link", "/api/experimental/telegram/link", {
    success,
    error: [ServiceUnavailableError],
  }).annotateMerge(
    annotations(
      "link",
      "Connect Telegram",
      "Make a link that connects whoever opens it in Telegram and presses Start. It works once, for ten minutes. Ends the connection there was.",
    ),
  ),
  HttpApiEndpoint.delete("telegram.unlink", "/api/experimental/telegram", { success }).annotateMerge(
    annotations("unlink", "Disconnect Telegram", "Stop taking messages from Telegram."),
  ),
] as const
