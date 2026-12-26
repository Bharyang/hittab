import { Addon } from "@hittab/core/addon"
import { Config } from "@hittab/core/config"
import { InvalidRequestError, ServiceUnavailableError } from "@hittab/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

const failed = {
  "Addon.SourceError": (error: Addon.SourceError) =>
    Effect.fail(new InvalidRequestError({ message: error.message, field: "source" })),
  "Addon.DownloadError": (error: Addon.DownloadError) =>
    Effect.fail(new ServiceUnavailableError({ message: error.message, service: "addon" })),
}

export const AddonHandler = HttpApiBuilder.group(Api, "server.addon", (handlers) =>
  handlers
    .handle("addon.list", () => response(Addon.Service.use((addon) => addon.list())))
    .handle("addon.inspect", (ctx) =>
      response(Addon.Service.use((addon) => addon.inspect(ctx.payload.source)).pipe(Effect.catchTags(failed))),
    )
    .handle("addon.install", (ctx) =>
      response(
        Effect.gen(function* () {
          const addons = yield* Addon.Service
          const config = yield* Config.Service
          const found = yield* addons.inspect(ctx.payload.source, ctx.payload.commit)
          // A tool the person set up under the same name stays theirs.
          const before = (yield* addons.list()).find((x) => x.id === found.id)?.servers ?? []
          const entries = yield* config.entries()
          const taken = found.servers.find(
            (server) =>
              !before.some((x) => x.name === server.name) &&
              entries.some((entry) => entry.type === "document" && entry.info.mcp?.servers?.[server.name]),
          )
          if (taken)
            return yield* new InvalidRequestError({
              message: `You already have a tool called ${taken.name}. Remove it first to install this add-on.`,
              field: "source",
            })
          const installed = yield* addons.install(ctx.payload.source, ctx.payload.commit)
          if (Object.keys(installed.servers).length && config.update)
            yield* config.update({ mcp: { servers: installed.servers } }).pipe(Effect.orDie)
          return installed.info
        }).pipe(Effect.catchTags(failed)),
      ),
    )
    .handle(
      "addon.remove",
      Effect.fnUntraced(function* (ctx) {
        const addons = yield* Addon.Service
        const config = yield* Config.Service
        const servers = yield* addons.remove(ctx.params.addonID)
        if (servers.length && config.update)
          yield* config
            .update({ mcp: { servers: Object.fromEntries(servers.map((name) => [name, null])) } })
            .pipe(Effect.orDie)
      }),
    ),
)
