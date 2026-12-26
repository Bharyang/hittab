import { Project } from "@hittab/core/project"
import { ProjectClone } from "@hittab/core/project/clone"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { InvalidRequestError, ProjectNotFoundError } from "@hittab/protocol/errors"

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  Effect.gen(function* () {
    const cloning = yield* ProjectClone.Service
    return handlers
      .handle("project.list", (ctx) => Project.Service.use((project) => project.list(ctx.query)))
      .handle("project.update", (ctx) =>
        Project.Service.use((project) =>
          project.update({ ...ctx.payload, projectID: ctx.params.projectID }).pipe(
            Effect.mapError(
              () =>
                new ProjectNotFoundError({
                  projectID: ctx.params.projectID,
                  message: `Project not found: ${ctx.params.projectID}`,
                }),
            ),
          ),
        ),
      )
      .handle("project.clone", (ctx) =>
        cloning.clone(ctx.payload.remote).pipe(
          Effect.map((directory) => ({ directory })),
          Effect.mapError((error) => new InvalidRequestError({ message: error.message })),
        ),
      )
  }),
)
