import { Effect } from "effect"
import { Telegram } from "@hittab/core/telegram"
import { ServiceUnavailableError } from "@hittab/protocol/errors"

export const makeTelegram = Effect.gen(function* () {
  const telegram = yield* Telegram.Service
  return {
    get: () => telegram.info().pipe(Effect.map((data) => ({ data }))),
    changed: () => telegram.changed().pipe(Effect.map((data) => ({ data }))),
    link: () =>
      telegram.link().pipe(
        Effect.map((data) => ({ data })),
        Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "telegram" })),
      ),
    unlink: () => telegram.unlink().pipe(Effect.map((data) => ({ data }))),
  }
})
