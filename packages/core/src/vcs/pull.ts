export * as VcsPull from "./pull.js"

import { Context, Duration, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import type { Vcs } from "@hittab/schema/vcs"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { AppProcess } from "@hittab/util/process"
import { Environment } from "../environment/index.js"
import { Location } from "../location.js"
import { gitExecutable } from "../util/git-executable.js"
import { repositoryPage } from "./publish.js"

/** How much of the end of a check's log is returned. */
const LOG = 12_000

/** Something GitHub or the sign-in refused, in words for the person. */
export class PullError extends Schema.TaggedError<PullError>()("Vcs.PullError", { message: Schema.String }) {}

/** Pull requests of the project's GitHub repository, with the sign-in Git or `gh` already has on this computer. */
export interface Interface {
  readonly list: () => Effect.Effect<Vcs.PullList, PullError>
  readonly get: (number: number) => Effect.Effect<Vcs.PullDetail, PullError>
  readonly log: (job: number) => Effect.Effect<Vcs.PullLog, PullError>
  readonly reply: (number: number, input: Vcs.PullReply) => Effect.Effect<void, PullError>
  readonly merge: (number: number, input: Vcs.PullMerge) => Effect.Effect<void, PullError>
  /** Has Git's own sign-in window ask for GitHub, where the computer has one. */
  readonly signIn: () => Effect.Effect<void, PullError>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/VcsPull") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const environment = yield* Environment.Service
    const location = yield* Location.Service
    const processes = yield* AppProcess.Service
    const http = yield* HttpClient.HttpClient

    const run = (command: string, args: string[], stdin?: string, ask = false) =>
      processes
        .run(
          ChildProcess.make(command, args, {
            cwd: location.project.directory,
            extendEnv: true,
            // A terminal question would wait forever; the credential manager's window only opens when asked for.
            env: {
              GIT_TERMINAL_PROMPT: "0",
              GCM_INTERACTIVE: ask ? "auto" : "never",
              GIT_ASKPASS: "",
              SSH_ASKPASS: "",
            },
            ...(stdin === undefined ? { stdin: "ignore" as const } : {}),
          }),
          stdin === undefined ? undefined : { stdin },
        )
        .pipe(
          Effect.timeout((ask ? "5 minutes" : "15 seconds") satisfies Duration.Input),
          Effect.map((result) => (result.exitCode === 0 ? result.stdout.toString("utf8").trim() : "")),
          Effect.orElseSucceed(() => ""),
        )

    const repository = Effect.fnUntraced(function* () {
      if (!environment.local || location.vcs?.type !== "git") return undefined
      const names = (yield* run(gitExecutable(), ["remote"])).split("\n")
      const remote = names.includes("origin") ? "origin" : names[0]
      return remote ? githubRepository(yield* run(gitExecutable(), ["remote", "get-url", remote])) : undefined
    })

    const credential = (repo: Repository, ask = false) =>
      run(gitExecutable(), ["credential", "fill"], question(repo), ask)
    const token = Effect.fnUntraced(function* (repo: Repository) {
      const password = (yield* credential(repo)).match(/^password=(.+)$/m)?.[1]
      return password ?? ((yield* run("gh", ["auth", "token", "--hostname", repo.host])) || undefined)
    })

    /** The repository and a sign-in for it, for everything but the list, which explains what is missing itself. */
    const access = Effect.fnUntraced(function* () {
      const repo = yield* repository()
      if (!repo) return yield* new PullError({ message: "This project isn't on GitHub." })
      const secret = yield* token(repo)
      if (!secret) return yield* new PullError({ message: "Sign in to GitHub first." })
      return { repo, secret }
    })
    type Access = Effect.Success<ReturnType<typeof access>>

    const send = (at: Access, request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(
          request.pipe(
            HttpClientRequest.bearerToken(at.secret),
            HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
            HttpClientRequest.setHeader("user-agent", "hittab"),
          ),
        )
        .pipe(
          Effect.timeout("40 seconds"),
          Effect.mapError(
            () => new PullError({ message: "GitHub didn't answer. Check your connection and try again." }),
          ),
          Effect.flatMap((response) =>
            response.status < 300
              ? Effect.succeed(response)
              : HttpClientResponse.schemaBodyJson(Refusal)(response).pipe(
                  Effect.orElseSucceed(() => ({ message: undefined, errors: undefined })),
                  Effect.flatMap((body) => Effect.fail(new PullError({ message: refusal(response.status, body) }))),
                ),
          ),
        )
    const decode =
      <S extends Schema.Top>(schema: S) =>
      (response: HttpClientResponse.HttpClientResponse) =>
        HttpClientResponse.schemaBodyJson(schema)(response).pipe(
          Effect.mapError(() => new PullError({ message: "GitHub's answer couldn't be read." })),
        )
    const rest = (at: Access, path: string) => `${at.repo.rest}/repos/${at.repo.owner}/${at.repo.name}/${path}`

    const query = <S extends Schema.Top>(at: Access, text: string, schema: S, number?: number) =>
      send(
        at,
        HttpClientRequest.post(at.repo.graphql).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            query: text,
            variables: { owner: at.repo.owner, name: at.repo.name, ...(number === undefined ? {} : { number }) },
          }),
        ),
      ).pipe(
        Effect.flatMap(
          decode(Schema.Struct({ data: Schema.optional(Schema.Unknown), errors: Schema.optional(Errors) })),
        ),
        Effect.flatMap((answer) =>
          Schema.decodeUnknownEffect(schema)(answer.data).pipe(
            Effect.mapError(
              () => new PullError({ message: answer.errors?.[0]?.message ?? "GitHub's answer couldn't be read." }),
            ),
          ),
        ),
      )

    return Service.of({
      list: Effect.fn("VcsPull.list")(function* () {
        const repo = yield* repository()
        if (!repo) return { access: "unsupported" as const, items: [] }
        const name = `${repo.owner}/${repo.name}`
        const secret = yield* token(repo)
        if (!secret) return { access: "signin" as const, repository: name, items: [] }
        const found = yield* query({ repo, secret }, LIST, ListAnswer)
        return {
          access: "ready" as const,
          repository: name,
          items: found.repository.pullRequests.nodes.map(summary),
        }
      }),
      get: Effect.fn("VcsPull.get")(function* (number: number) {
        const at = yield* access()
        const [found, files] = yield* Effect.all(
          [
            query(at, DETAIL, DetailAnswer, number),
            send(at, HttpClientRequest.get(rest(at, `pulls/${number}/files?per_page=100`))).pipe(
              Effect.flatMap(decode(Schema.Array(File))),
            ),
          ],
          { concurrency: 2 },
        )
        return detail(found, files)
      }),
      log: Effect.fn("VcsPull.log")(function* (job: number) {
        const at = yield* access()
        const response = yield* send(at, HttpClientRequest.get(rest(at, `actions/jobs/${job}/logs`)))
        const text = yield* response.text.pipe(
          Effect.mapError(() => new PullError({ message: "The log couldn't be read." })),
        )
        return { text: logEnd(text) }
      }),
      reply: Effect.fn("VcsPull.reply")(function* (number: number, input: Vcs.PullReply) {
        const body = input.body?.trim() ?? ""
        if (!body && input.kind !== "approve") return yield* new PullError({ message: "Write something first." })
        const at = yield* access()
        yield* send(
          at,
          input.kind === "comment"
            ? HttpClientRequest.post(rest(at, `issues/${number}/comments`)).pipe(
                HttpClientRequest.bodyJsonUnsafe({ body }),
              )
            : HttpClientRequest.post(rest(at, `pulls/${number}/reviews`)).pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  event: input.kind === "approve" ? "APPROVE" : "REQUEST_CHANGES",
                  ...(body ? { body } : {}),
                }),
              ),
        )
      }),
      merge: Effect.fn("VcsPull.merge")(function* (number: number, input: Vcs.PullMerge) {
        const at = yield* access()
        yield* send(
          at,
          HttpClientRequest.put(rest(at, `pulls/${number}/merge`)).pipe(
            HttpClientRequest.bodyJsonUnsafe({ merge_method: input.way, sha: input.head }),
          ),
        )
      }),
      signIn: Effect.fn("VcsPull.signIn")(function* () {
        const repo = yield* repository()
        if (!repo) return yield* new PullError({ message: "This project isn't on GitHub." })
        const answer = yield* credential(repo, true)
        if (!/^password=.+$/m.test(answer))
          return yield* new PullError({
            message:
              "This computer has no GitHub sign-in window. Install GitHub's command line app and run: gh auth login",
          })
        // Git keeps a sign-in only once it is told that it was a good one.
        yield* run(gitExecutable(), ["credential", "approve"], `${answer}\n\n`)
      }),
    })
  }),
)

interface Repository {
  readonly host: string
  readonly owner: string
  readonly name: string
  readonly rest: string
  readonly graphql: string
}

/** The GitHub repository a Git address points to. */
export function githubRepository(remote: string): Repository | undefined {
  const page = repositoryPage(remote)
  if (!page) return undefined
  const url = new URL(page)
  // People with two accounts name the second one's SSH address after GitHub's, such as github.com-work.
  const host = /^(www\.|ssh\.)?github\.com(-[\w-]+)?$/.test(url.hostname) ? "github.com" : url.host
  const [owner, name, ...rest] = url.pathname.slice(1).split("/")
  if (!owner || !name || rest.length > 0) return undefined
  if (host === "github.com")
    return { host, owner, name, rest: "https://api.github.com", graphql: "https://api.github.com/graphql" }
  if (!host.split(".").includes("github")) return undefined
  return { host, owner, name, rest: `https://${host}/api/v3`, graphql: `https://${host}/api/graphql` }
}

function question(repo: Repository) {
  return `protocol=https\nhost=${repo.host}\npath=${repo.owner}/${repo.name}.git\n\n`
}

/** The end of a log, without the times and colours at the front of every line. */
export function logEnd(text: string) {
  return text
    .slice(-LOG * 2)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "")
    .trim()
    .slice(-LOG)
}

const Errors = Schema.Array(Schema.Struct({ message: Schema.optional(Schema.String) }))
const Refusal = Schema.Struct({
  message: Schema.optional(Schema.String),
  errors: Schema.optional(Schema.Array(Schema.Unknown)),
})

function refusal(status: number, body: typeof Refusal.Type) {
  if (status === 401) return "GitHub no longer accepts this computer's sign-in. Sign in again."
  if (status === 409) return "Something was pushed since you opened this. Look at the changes again first."
  const said = [body.message, ...(body.errors ?? []).filter((error) => typeof error === "string")].filter(Boolean)
  if (said.length > 0) return `GitHub said: ${said.join(" ")}`
  return `GitHub refused this (${status}).`
}

const Author = Schema.NullOr(Schema.Struct({ login: Schema.String }))
const Rollup = Schema.NullOr(Schema.Struct({ state: Schema.String }))
const summaryFields = {
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  updatedAt: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  author: Author,
}
const Summary = Schema.Struct({
  ...summaryFields,
  commits: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ commit: Schema.Struct({ statusCheckRollup: Rollup }) })),
  }),
})
const ListAnswer = Schema.Struct({
  repository: Schema.Struct({ pullRequests: Schema.Struct({ nodes: Schema.Array(Summary) }) }),
})

const SUMMARY = `number title url isDraft state updatedAt headRefName baseRefName reviewDecision author { login }`
const LIST = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes {
    ${SUMMARY} commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  } } } }`

const CheckNode = Schema.Struct({
  name: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  conclusion: Schema.optional(Schema.NullOr(Schema.String)),
  detailsUrl: Schema.optional(Schema.NullOr(Schema.String)),
  databaseId: Schema.optional(Schema.NullOr(Schema.Int)),
  checkSuite: Schema.optional(
    Schema.NullOr(Schema.Struct({ app: Schema.NullOr(Schema.Struct({ slug: Schema.String })) })),
  ),
  context: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  targetUrl: Schema.optional(Schema.NullOr(Schema.String)),
})
const Note = { author: Author, body: Schema.String }
const DetailAnswer = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.Struct({
    viewerPermission: Schema.NullOr(Schema.String),
    mergeCommitAllowed: Schema.Boolean,
    squashMergeAllowed: Schema.Boolean,
    rebaseMergeAllowed: Schema.Boolean,
    viewerDefaultMergeMethod: Schema.String,
    pullRequest: Schema.Struct({
      ...summaryFields,
      body: Schema.String,
      headRefOid: Schema.String,
      changedFiles: Schema.Int,
      mergeable: Schema.String,
      mergeStateStatus: Schema.String,
      comments: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ ...Note, createdAt: Schema.String })) }),
      reviews: Schema.Struct({
        nodes: Schema.Array(
          Schema.Struct({
            ...Note,
            state: Schema.String,
            submittedAt: Schema.NullOr(Schema.String),
            comments: Schema.Struct({
              nodes: Schema.Array(
                Schema.Struct({
                  ...Note,
                  createdAt: Schema.String,
                  path: Schema.String,
                  line: Schema.NullOr(Schema.Int),
                }),
              ),
            }),
          }),
        ),
      }),
      commits: Schema.Struct({
        nodes: Schema.Array(
          Schema.Struct({
            commit: Schema.Struct({
              statusCheckRollup: Schema.NullOr(
                Schema.Struct({ state: Schema.String, contexts: Schema.Struct({ nodes: Schema.Array(CheckNode) }) }),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
})
const File = Schema.Struct({
  filename: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  patch: Schema.optional(Schema.String),
})

const DETAIL = `query($owner: String!, $name: String!, $number: Int!) { viewer { login } repository(owner: $owner, name: $name) {
  viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
  pullRequest(number: $number) { ${SUMMARY} body headRefOid changedFiles mergeable mergeStateStatus
    comments(last: 50) { nodes { author { login } body createdAt } }
    reviews(last: 40) { nodes { author { login } body state submittedAt
      comments(first: 30) { nodes { author { login } body createdAt path line } } } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
      ... on CheckRun { name status conclusion detailsUrl databaseId checkSuite { app { slug } } }
      ... on StatusContext { context state targetUrl }
    } } } } } }
  } } }`

/** GitHub shows a deleted account as this. */
const author = (from: typeof Author.Type) => from?.login ?? "ghost"

function summary(from: typeof Summary.Type): Vcs.Pull {
  return {
    number: from.number,
    title: from.title,
    author: author(from.author),
    branch: from.headRefName,
    base: from.baseRefName,
    url: from.url,
    state: from.state === "OPEN" ? (from.isDraft ? "draft" : "open") : from.state === "MERGED" ? "merged" : "closed",
    checks: rollup(from.commits.nodes[0]?.commit.statusCheckRollup?.state),
    review: decision(from.reviewDecision),
    updated: Date.parse(from.updatedAt),
  }
}

function rollup(state: string | undefined): Vcs.PullChecks {
  if (state === undefined) return "none"
  if (state === "SUCCESS") return "passed"
  return state === "PENDING" || state === "EXPECTED" ? "running" : "failed"
}

function decision(state: string | null): Vcs.Pull["review"] {
  if (state === "APPROVED") return "approved"
  if (state === "CHANGES_REQUESTED") return "changes"
  return state === "REVIEW_REQUIRED" ? "waiting" : "none"
}

function check(from: typeof CheckNode.Type): Vcs.PullCheck {
  // An older kind of check has one state; the newer ones are first running, then have a result.
  const result = from.context === undefined ? (from.status === "COMPLETED" ? from.conclusion : "PENDING") : from.state
  const url = from.detailsUrl ?? from.targetUrl
  return {
    name: from.name ?? from.context ?? "Check",
    state:
      result === "SUCCESS"
        ? "passed"
        : result === "PENDING" || result === "EXPECTED"
          ? "running"
          : result === "SKIPPED" || result === "NEUTRAL"
            ? "skipped"
            : "failed",
    // Whoever runs the check chose the address.
    ...(url?.startsWith("https://") ? { url } : {}),
    ...(from.databaseId && from.checkSuite?.app?.slug === "github-actions" ? { job: from.databaseId } : {}),
  }
}

function detail(from: typeof DetailAnswer.Type, files: ReadonlyArray<typeof File.Type>): Vcs.PullDetail {
  const repository = from.repository
  const pull = repository.pullRequest
  const usual = repository.viewerDefaultMergeMethod.toLowerCase()
  const allowed = [
    ...(repository.squashMergeAllowed ? (["squash"] as const) : []),
    ...(repository.mergeCommitAllowed ? (["merge"] as const) : []),
    ...(repository.rebaseMergeAllowed ? (["rebase"] as const) : []),
  ]
  const blocked = obstacle(pull, repository.viewerPermission)
  const order = { failed: 0, running: 1, passed: 2, skipped: 3 }
  return {
    pull: summary(pull),
    body: pull.body,
    head: pull.headRefOid,
    mine: pull.author?.login === from.viewer.login,
    checks: (pull.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [])
      .map(check)
      .toSorted((a, b) => order[a.state] - order[b.state]),
    comments: [
      ...pull.comments.nodes.map((note) => ({
        author: author(note.author),
        body: note.body,
        created: Date.parse(note.createdAt),
      })),
      ...pull.reviews.nodes.flatMap((review) => {
        const verdict = review.state === "APPROVED" || review.state === "CHANGES_REQUESTED" ? review.state : undefined
        return [
          // A review that only holds comments on lines has nothing of its own to say.
          ...(review.submittedAt && (review.body || verdict)
            ? [
                {
                  author: author(review.author),
                  body: review.body,
                  created: Date.parse(review.submittedAt),
                  ...(verdict
                    ? { verdict: verdict === "APPROVED" ? ("approved" as const) : ("changes" as const) }
                    : {}),
                },
              ]
            : []),
          ...(review.submittedAt ? review.comments.nodes : []).map((note) => ({
            author: author(note.author),
            body: note.body,
            created: Date.parse(note.createdAt),
            file: note.path,
            ...(note.line === null ? {} : { line: note.line }),
          })),
        ]
      }),
    ].toSorted((a, b) => a.created - b.created),
    files: files.map((file) => ({
      file: file.filename,
      additions: file.additions,
      deletions: file.deletions,
      ...(file.patch ? { patch: file.patch } : {}),
    })),
    changed: pull.changedFiles,
    ways: allowed.toSorted((a, b) => Number(b === usual) - Number(a === usual)),
    ...(blocked ? { blocked } : {}),
  }
}

function obstacle(
  pull: (typeof DetailAnswer.Type)["repository"]["pullRequest"],
  permission: string | null,
): Vcs.PullDetail["blocked"] {
  if (pull.state !== "OPEN") return "closed"
  if (!["WRITE", "MAINTAIN", "ADMIN"].includes(permission ?? "")) return "access"
  if (pull.isDraft) return "draft"
  if (pull.mergeable === "CONFLICTING") return "conflicts"
  if (pull.mergeStateStatus === "BEHIND") return "behind"
  if (pull.mergeStateStatus === "BLOCKED") return "rules"
  return undefined
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Environment.node, Location.node, AppProcess.node, httpClient],
})
