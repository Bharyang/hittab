export * as Telegram from "./telegram.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

/** How this computer is connected to its person's Telegram. */
export const Info = Schema.Union([
  Schema.Struct({ status: Schema.Literal("off") }),
  Schema.Struct({
    status: Schema.Literal("waiting"),
    url: Schema.String.annotate({ description: "Opens the bot in Telegram. Show it as a link and as a QR code." }),
    expires: Schema.Number,
  }),
  Schema.Struct({
    status: Schema.Literal("linked"),
    person: Schema.String.annotate({ description: "The name on the Telegram account." }),
    computer: Schema.String.annotate({ description: "What the bot calls this computer." }),
    problem: Schema.String.pipe(optional).annotate({
      description: "Set while the messages can't be fetched. It is tried again by itself.",
    }),
  }),
])
  .pipe(Schema.toTaggedUnion("status"))
  .annotate({ identifier: "Telegram.Info" })
export type Info = typeof Info.Type
