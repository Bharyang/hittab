import { Vcs } from "@hittab/core/vcs"
import { VcsPublish } from "@hittab/core/vcs/publish"
import { VcsPull } from "@hittab/core/vcs/pull"
import { Project } from "@hittab/core/project"
import { Worktree } from "@hittab/core/worktree"
import { Bus } from "@hittab/core/bus"
import { Location } from "@hittab/core/location"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "@hittab/protocol/errors"
import { VcsInitNotSupportedError } from "@hittab/protocol/groups/vcs"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { locationErrors, response } from "../location"

const refused = (error: VcsPull.PullError) => new InvalidRequestError({ message: error.message })

export const VcsHandler = HttpApiBuilder.group(Api, "server.vcs", (handlers) =>
  Effect.gen(function* () {
    const project = yield* Project.Service
    const bus = yield* Bus.Service
    const locations = yield* LocationServiceMap.Service
    return handlers
      .handle("vcs.init", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          const directory = location.project.directory
          const providerID = ctx.query.provider ?? "git"
          const vcs = yield* Vcs.Service
          yield* vcs.initialize(providerID).pipe(
            // A terminal or the agent may have started it after this Location loaded, which then only has to load it.
            Effect.catchIf(
              (error) => error.kind === "conflict" && location.vcs === undefined,
              () => Effect.void,
            ),
            Effect.mapError((error) => {
              if (error.kind === "missing")
                return new InvalidRequestError({ message: "Project directory does not exist", field: "location" })
              if (error.kind === "conflict")
                return new ConflictError({ message: "Project already has version control", resource: directory })
              if (error.kind === "unknown")
                return new InvalidRequestError({
                  message: "Unknown VCS provider",
                  field: "provider",
                })
              if (error.kind === "unsupported")
                return new VcsInitNotSupportedError({
                  providerID,
                  message: "VCS provider does not support initialization",
                })
              return new ServiceUnavailableError({ service: providerID, message: "VCS initialization failed" })
            }),
          )
          const resolved = yield* project.resolve(directory, { local: location.workspaceID === undefined })
          if (!resolved.vcs)
            return yield* new ServiceUnavailableError({ service: providerID, message: "VCS initialization failed" })
          yield* locations.invalidate(
            Location.Ref.make({ directory: location.directory, workspaceID: location.workspaceID }),
          )
          yield* bus.publish(Worktree.Event.Updated, { projectID: resolved.id })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle("vcs.get", () =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs.info()
          }),
        ),
      )
      .handle("vcs.base", () =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs
              .base()
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "vcs", message: error.message })))
          }),
        ),
      )
      .handle("vcs.status", () =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs.status()
          }),
        ),
      )
      .handle("vcs.branch.list", (ctx) =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs.branches({ search: ctx.query.search, limit: Math.min(ctx.query.limit ?? 50, 100) })
          }),
        ),
      )
      .handle("vcs.publishState", () =>
        response(
          Effect.gen(function* () {
            const publishing = yield* VcsPublish.Service
            return yield* publishing.state()
          }),
        ),
      )
      .handle("vcs.publish", (ctx) =>
        response(
          Effect.gen(function* () {
            const publishing = yield* VcsPublish.Service
            return yield* publishing
              .publish(ctx.payload)
              .pipe(Effect.mapError((error) => new InvalidRequestError({ message: error.message })))
          }),
        ),
      )
      .handle("vcs.pulls", () =>
        response(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            return yield* pulls.list().pipe(Effect.mapError(refused))
          }),
        ),
      )
      .handle("vcs.pullSignIn", () =>
        locationErrors(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            yield* pulls.signIn().pipe(Effect.mapError(refused))
            return HttpApiSchema.NoContent.make()
          }),
        ),
      )
      .handle("vcs.pull", (ctx) =>
        response(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            return yield* pulls.get(ctx.params.number).pipe(Effect.mapError(refused))
          }),
        ),
      )
      .handle("vcs.pullLog", (ctx) =>
        response(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            return yield* pulls.log(ctx.params.job).pipe(Effect.mapError(refused))
          }),
        ),
      )
      .handle("vcs.pullReply", (ctx) =>
        locationErrors(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            yield* pulls.reply(ctx.params.number, ctx.payload).pipe(Effect.mapError(refused))
            return HttpApiSchema.NoContent.make()
          }),
        ),
      )
      .handle("vcs.pullMerge", (ctx) =>
        locationErrors(
          Effect.gen(function* () {
            const pulls = yield* VcsPull.Service
            yield* pulls.merge(ctx.params.number, ctx.payload).pipe(Effect.mapError(refused))
            return HttpApiSchema.NoContent.make()
          }),
        ),
      )
      .handle("vcs.diff", (ctx) =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs
              .diff(ctx.query.mode, {
                context: ctx.query.context,
                base: ctx.query.base,
                untracked: ctx.query.untracked,
              })
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "vcs", message: error.message })))
          }),
        ),
      )
  }),
)
