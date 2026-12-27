export * as TelegramRelay from "./relay.js"

import { Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { optional } from "@hittab/schema/schema"
import { ConsoleAccess } from "../console-access.js"

/** The bot's website, which passes messages on. */
export const Linked = Schema.Struct({ device: Schema.String, url: Schema.String, expires: Schema.Number })

const File = Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String })
export const Update = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("message"),
    seq: Schema.Number,
    text: Schema.String,
    message: Schema.Number,
    replyTo: Schema.Number.pipe(optional),
    file: File.pipe(optional),
  }),
  Schema.Struct({
    type: Schema.Literal("tap"),
    seq: Schema.Number,
    data: Schema.String,
    query: Schema.String,
    message: Schema.Number,
  }),
])
export type Update = typeof Update.Type
export const Polled = Schema.Struct({
  status: Schema.Literals(["waiting", "linked"]),
  person: Schema.String,
  wait: Schema.Number,
  updates: Schema.Array(Update),
})
const Sent = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.Number.pipe(optional),
  description: Schema.String.pipe(optional),
  error_code: Schema.Number.pipe(optional),
  parameters: Schema.Struct({ retry_after: Schema.Number.pipe(optional) }).pipe(optional),
})
export type Sent = typeof Sent.Type
const Problem = Schema.Struct({ message: Schema.String })

/** The person disconnected this computer, or the code ran out. */
export class GoneError extends Schema.TaggedError<GoneError>()("TelegramRelay.GoneError", {}) {}
export class UnavailableError extends Schema.TaggedError<UnavailableError>()("TelegramRelay.UnavailableError", {
  message: Schema.String,
}) {}

const OFFLINE = "HitTab's website couldn't be reached. Check your internet connection and try again."

export const make = (http: HttpClient.HttpClient) => {
  const post = <S extends Schema.Top>(
    path: string,
    schema: S,
    input: { readonly device?: string; readonly body?: object; readonly within?: number },
  ) =>
    Effect.gen(function* () {
      const response = yield* ConsoleAccess.request(http, {
        method: "POST",
        url: `${ConsoleAccess.defaultServer}/api/telegram/${path}`,
        headers: input.device ? { authorization: `Bearer ${input.device}` } : {},
        body: input.body ?? {},
      })
      if (response.status === 410) return yield* new GoneError()
      if (response.status !== 200) {
        const problem = yield* ConsoleAccess.problem(response, Problem)
        return yield* new UnavailableError({ message: problem?.message ?? OFFLINE })
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response)
    }).pipe(
      Effect.scoped,
      Effect.timeout(input.within ?? 30_000),
      Effect.catchIf(
        (error) => !(error instanceof GoneError || error instanceof UnavailableError),
        () => Effect.fail(new UnavailableError({ message: OFFLINE })),
      ),
    )

  return {
    link: (name: string) => post("link", Linked, { body: { name } }),
    // The website holds the request for up to 25 seconds, until there is something to fetch.
    poll: (device: string, after: number) => post("poll", Polled, { device, body: { after }, within: 45_000 }),
    unlink: (device: string) => post("unlink", Schema.Unknown, { device }),
    /** Telegram asks senders to slow down with the seconds to wait. */
    send: Effect.fnUntraced(function* (device: string, method: string, body: object) {
      const attempt = post("send", Sent, { device, body: { method, body } })
      for (let tries = 0; tries < 3; tries++) {
        const sent = yield* attempt
        if (sent.error_code !== 429 && sent.error_code !== 502) return sent
        yield* Effect.sleep(`${Math.min(sent.parameters?.retry_after ?? 2, 60)} seconds`)
      }
      return yield* attempt
    }),
    /** Shows a picture, in the place of an earlier one when `replace` names it. A website that can't yet takes none. */
    photo: (
      device: string,
      picture: { readonly bytes: Uint8Array; readonly mime: string; readonly caption: string; readonly replace?: number },
    ) =>
      Effect.gen(function* () {
        const response = yield* ConsoleAccess.request(http, {
          method: "POST",
          url: `${ConsoleAccess.defaultServer}/api/telegram/photo`,
          headers: {
            authorization: `Bearer ${device}`,
            "x-picture-type": picture.mime,
            // Headers carry no emoji.
            "x-picture-caption": Buffer.from(picture.caption).toString("base64"),
            ...(picture.replace !== undefined && { "x-picture-replace": String(picture.replace) }),
          },
          body: picture.bytes,
        })
        if (response.status !== 200) return undefined
        return yield* HttpClientResponse.schemaBodyJson(Sent)(response)
      }).pipe(Effect.scoped, Effect.timeout(60_000), Effect.option, Effect.map(Option.getOrUndefined)),
    file: (device: string, id: string) =>
      Effect.gen(function* () {
        const response = yield* ConsoleAccess.request(http, {
          method: "POST",
          url: `${ConsoleAccess.defaultServer}/api/telegram/file`,
          headers: { authorization: `Bearer ${device}` },
          body: { id },
        })
        if (response.status !== 200) return undefined
        return new Uint8Array(yield* response.arrayBuffer)
      }).pipe(Effect.scoped, Effect.timeout(60_000), Effect.option, Effect.map(Option.getOrUndefined)),
  }
}
export type Relay = ReturnType<typeof make>
