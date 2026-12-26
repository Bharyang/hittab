import { Location } from "@hittab/core/location"
import { Secret } from "@hittab/core/secret"
import { InvalidRequestError } from "@hittab/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

const refused = (error: Secret.SecretError) => new InvalidRequestError({ message: error.message })
const place = Location.Service.use((location) => Effect.succeed(Secret.placeOf(location)))

export const SecretHandler = HttpApiBuilder.group(Api, "server.secret", (handlers) =>
  Effect.gen(function* () {
    const secrets = yield* Secret.Service
    return handlers
      .handle("secret.list", () => response(place.pipe(Effect.flatMap(secrets.list))))
      .handle("secret.set", (ctx) =>
        Effect.gen(function* () {
          yield* secrets.set(yield* place, ctx.params.name, ctx.payload.value).pipe(Effect.mapError(refused))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle("secret.remove", (ctx) =>
        Effect.gen(function* () {
          yield* secrets.remove(yield* place, ctx.params.name).pipe(Effect.mapError(refused))
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)
