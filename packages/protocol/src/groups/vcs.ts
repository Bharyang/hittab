import { FileDiff } from "@hittab/schema/file-diff"
import { Location } from "@hittab/schema/location"
import { NonNegativeInt, PositiveInt, optional } from "@hittab/schema/schema"
import { Vcs } from "@hittab/schema/vcs"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { LocationQuery, locationQueryOpenApi } from "./location.js"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "../errors.js"

const InitQuery = Schema.Struct({
  ...LocationQuery.fields,
  provider: Schema.optional(Schema.String).annotateKey({ description: "VCS provider to initialize. Defaults to git." }),
})

export class VcsInitNotSupportedError extends Schema.TaggedError<VcsInitNotSupportedError>()(
  "VcsInitNotSupportedError",
  { providerID: Schema.String, message: Schema.String },
  { httpApiStatus: 501 },
) {}

const BranchesQuery = Schema.Struct({
  ...LocationQuery.fields,
  search: Schema.optional(Schema.String),
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional),
})

const DiffQuery = Schema.Struct({
  ...LocationQuery.fields,
  mode: Vcs.Mode,
  base: optional(Schema.String),
  context: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
  untracked: optional(Vcs.Untracked),
})

const PullNumber = Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt))

export const VcsGroup = HttpApiGroup.make("server.vcs")
  .add(
    HttpApiEndpoint.post("vcs.init", "/api/vcs/init", {
      query: InitQuery,
      success: HttpApiSchema.NoContent,
      error: [ConflictError, InvalidRequestError, VcsInitNotSupportedError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.init",
          summary: "Initialize VCS repository",
          description:
            "Initialize a repository using the selected VCS provider in a markerless project's directory and refresh its location services. Omitting provider defaults to git; built-in git and hg providers support initialization. An unknown provider returns 400; a registered provider without init returns 501.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.get", "/api/vcs", {
      query: LocationQuery,
      success: Location.response(Vcs.Info),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.get",
          summary: "VCS info",
          description: "Get current and default branch information for the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.base", "/api/vcs/base", {
      query: LocationQuery,
      success: Location.response(Schema.NullOr(Vcs.Base)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.base",
          summary: "VCS review base",
          description:
            "Infer a local review base from named branch creation history, or the repository default only when currently on that branch. Returns null before the first commit or when the provider lacks base metadata; ambiguous Git history requires an explicit base on diff requests.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.status", "/api/vcs/status", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Vcs.FileStatus)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.status",
          summary: "VCS status",
          description: "List uncommitted working-copy changes relative to the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.branch.list", "/api/vcs/branch", {
      query: BranchesQuery,
      success: Location.response(Vcs.BranchList),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.branch.list",
          summary: "VCS branches",
          description: "List local and remote branches available at the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.diff", "/api/vcs/diff", {
      query: DiffQuery,
      success: Location.response(Schema.Array(FileDiff.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.diff",
          summary: "VCS diff",
          description:
            "Diff HEAD to the working copy (working), the base merge-base to the working copy (branch), or the base merge-base to HEAD (committed). Omitting base preserves repository-default comparison; supplying it overrides the comparison without saving it.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.publishState", "/api/experimental/vcs/publish", {
      query: LocationQuery,
      success: Location.response(Vcs.PublishState),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.publishState",
          summary: "What can be published",
          description:
            "Return the branch, its remote and how many commits the remote lacks. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("vcs.publish", "/api/experimental/vcs/publish", {
      query: LocationQuery,
      payload: Vcs.PublishInput,
      success: Location.response(Vcs.Published),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.publish",
          summary: "Commit and push",
          description:
            "Commit every change in the working copy, and push it or prepare a pull request when asked. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.pulls", "/api/experimental/vcs/pull", {
      query: LocationQuery,
      success: Location.response(Vcs.PullList),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pulls",
          summary: "Pull requests",
          description:
            "List the open pull requests of the project's GitHub repository, with the sign-in Git or gh has on the server's computer. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("vcs.pullSignIn", "/api/experimental/vcs/pull/sign-in", {
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pullSignIn",
          summary: "Sign in to GitHub",
          description:
            "Open Git's own GitHub sign-in on the server's computer and wait for it. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.pull", "/api/experimental/vcs/pull/:number", {
      params: { number: PullNumber },
      query: LocationQuery,
      success: Location.response(Vcs.PullDetail),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pull",
          summary: "Pull request",
          description:
            "Return one pull request with its checks, comments, changed files and whether it can be merged. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.pullLog", "/api/experimental/vcs/pull/log/:job", {
      params: { job: PullNumber },
      query: LocationQuery,
      success: Location.response(Vcs.PullLog),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pullLog",
          summary: "Check log",
          description:
            "Return the end of the log of a GitHub Actions check. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("vcs.pullReply", "/api/experimental/vcs/pull/:number/reply", {
      params: { number: PullNumber },
      query: LocationQuery,
      payload: Vcs.PullReply,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pullReply",
          summary: "Reply to a pull request",
          description:
            "Comment on a pull request, approve it or ask for changes, as the person signed in to GitHub. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("vcs.pullMerge", "/api/experimental/vcs/pull/:number/merge", {
      params: { number: PullNumber },
      query: LocationQuery,
      payload: Vcs.PullMerge,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.pullMerge",
          summary: "Merge a pull request",
          description:
            "Merge a pull request, unless its branch moved since the commit in head. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "vcs",
      description: "Location-scoped version control routes.",
    }),
  )
