import { UsageLimits } from "@hittab/core/usage-limits"
import { ServiceUnavailableError } from "@hittab/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const UsageHandler = HttpApiBuilder.group(Api, "server.usage", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "usage.limits",
        Effect.fn("server.usage.limits")(function* () {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits.get().pipe(
              Effect.map((info) => info ?? null),
              Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
            ),
          )
        }),
      )
      .handle(
        "usage.welcome",
        Effect.fn("server.usage.welcome")(function* () {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits
              .welcome()
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
              ),
          )
        }),
      )
      .handle(
        "usage.card",
        Effect.fn("server.usage.card")(function* () {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits
              .card()
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
              ),
          )
        }),
      )
      .handle(
        "usage.support",
        Effect.fn("server.usage.support")(function* (ctx) {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits
              .support(ctx.payload)
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
              ),
          )
        }),
      )
      .handle(
        "usage.link",
        Effect.fn("server.usage.link")(function* (ctx) {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits
              .link(ctx.payload)
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
              ),
          )
        }),
      )
      .handle(
        "usage.purchase",
        Effect.fn("server.usage.purchase")(function* (ctx) {
          const limits = yield* UsageLimits.Service
          return yield* response(
            limits
              .purchase(ctx.payload)
              .pipe(
                Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "hittab" })),
              ),
          )
        }),
      )
  }),
)
