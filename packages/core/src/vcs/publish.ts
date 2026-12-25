export * as VcsPublish from "./publish.js"

import { Context, Duration, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/process"
import type { Vcs } from "@hittab/schema/vcs"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { AppProcess } from "@hittab/util/process"
import { Environment } from "../environment/index.js"
import { Location } from "../location.js"
import { gitExecutable } from "../util/git-executable.js"

/** A Git step that didn't work, in Git's own words. */
export class PublishError extends Schema.TaggedError<PublishError>()("Vcs.PublishError", {
  message: Schema.String,
}) {}

export interface Interface {
  readonly state: () => Effect.Effect<Vcs.PublishState>
  readonly publish: (input: Vcs.PublishInput) => Effect.Effect<Vcs.Published, PublishError>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/VcsPublish") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const environment = yield* Environment.Service
    const location = yield* Location.Service
    const processes = yield* AppProcess.Service
    const available = environment.local && location.vcs?.type === "git"

    const git = (args: string[], limit: Duration.Input = "30 seconds") =>
      processes
        .run(
          ChildProcess.make(gitExecutable(), args, {
            cwd: location.project.directory,
            extendEnv: true,
            // Nobody can answer a question asked in a hidden terminal.
            env: { GIT_TERMINAL_PROMPT: "0" },
            stdin: "ignore",
          }),
        )
        .pipe(
          Effect.timeout(limit),
          Effect.mapError(() => new PublishError({ message: "Git didn't answer." })),
          Effect.map((result) => ({
            ok: result.exitCode === 0,
            text: result.stdout.toString("utf8").trim(),
            why: result.stderr.toString("utf8").trim() || result.stdout.toString("utf8").trim() || "Git failed.",
          })),
        )
    const read = (args: string[]) =>
      git(args).pipe(
        Effect.map((result) => (result.ok && result.text !== "" ? result.text : undefined)),
        Effect.orElseSucceed(() => undefined),
      )
    const must = (args: string[], limit?: Duration.Input) =>
      git(args, limit).pipe(
        Effect.flatMap((result) =>
          result.ok ? Effect.succeed(result.text) : Effect.fail(new PublishError({ message: result.why })),
        ),
      )

    const remoteName = Effect.fnUntraced(function* () {
      const names = (yield* read(["remote"]))?.split("\n") ?? []
      return names.includes("origin") ? "origin" : names[0]
    })
    const branchName = () => read(["symbolic-ref", "--quiet", "--short", "HEAD"])
    const defaultBranch = Effect.fnUntraced(function* (remote: string | undefined) {
      const head = remote && (yield* read(["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]))
      if (head) return head.slice(remote.length + 1)
      const local = (yield* read(["for-each-ref", "--format=%(refname:short)", "refs/heads/main", "refs/heads/master"]))
      return local?.split("\n")[0]
    })

    return Service.of({
      state: Effect.fn("VcsPublish.state")(function* () {
        if (!available) return { ahead: 0, pull: false }
        const [branch, remote] = yield* Effect.all([branchName(), remoteName()], { concurrency: 2 })
        const [base, ahead, url] = yield* Effect.all(
          [
            defaultBranch(remote),
            remote ? read(["rev-list", "--count", "HEAD", "--not", `--remotes=${remote}`]) : Effect.undefined,
            remote ? read(["remote", "get-url", remote]) : Effect.undefined,
          ],
          { concurrency: 3 },
        )
        const site = url ? repositoryPage(url) : undefined
        return {
          ...(branch ? { branch } : {}),
          ...(base ? { default: base } : {}),
          ...(remote ? { remote } : {}),
          ahead: Number(ahead ?? 0),
          pull: site !== undefined && pullPage(site, "x") !== undefined,
        }
      }),
      publish: Effect.fn("VcsPublish.publish")(function* (input: Vcs.PublishInput) {
        if (!available) return yield* new PublishError({ message: "This folder isn't a Git repository." })
        const remote = yield* remoteName()
        if ((input.push || input.pull) && !remote)
          return yield* new PublishError({ message: "This project has no remote yet, so there is nowhere to push it." })
        const message = input.message?.trim()
        const current = yield* branchName()
        if (!current) return yield* new PublishError({ message: "Switch to a branch first." })
        // A pull request needs a branch of its own.
        const own = input.pull && current === (yield* defaultBranch(remote))
        const branch = own ? yield* freeBranch(message ?? "changes") : current
        if (own) yield* must(["switch", "--create", branch])
        yield* must(["add", "--all"])
        const staged = !(yield* git(["diff", "--cached", "--quiet"])).ok
        if (staged) {
          if (!message) return yield* new PublishError({ message: "Write what changed first." })
          yield* must(["commit", "--message", message], "3 minutes")
        }
        if (input.push || input.pull) yield* must(["push", "--set-upstream", remote!, branch], "5 minutes")
        const url = input.pull ? yield* read(["remote", "get-url", remote!]) : undefined
        const site = url ? repositoryPage(url) : undefined
        const pull = site && pullPage(site, branch)
        return { branch, committed: staged, pushed: input.push === true || input.pull === true, ...(pull ? { pull } : {}) }
      }),
    })

    /** A branch named after the change that isn't there yet. */
    function freeBranch(message: string) {
      const words = message.split("\n")[0]!.toLowerCase().replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "").match(/[a-z0-9]+/g)
      const name = (words ?? ["changes"]).slice(0, 5).join("-").slice(0, 50)
      return Effect.gen(function* () {
        const taken = new Set((yield* read(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]))?.split("\n"))
        if (!taken.has(name)) return name
        return `${name}-${Array.from({ length: taken.size + 1 }, (_, index) => index + 2).find((n) => !taken.has(`${name}-${n}`))}`
      })
    }
  }),
)

/** The web page of a repository, from the address Git uses for it. Any sign-in in the address is left out. */
export function repositoryPage(remote: string) {
  const ssh = remote.match(/^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)(?::\d+\/|[:/])(.+?)(?:\.git)?\/?$/)
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`
  const web = remote.match(/^https?:\/\/(?:[^@/]+@)?([\w.-]+(?::\d+)?)\/(.+?)(?:\.git)?\/?$/)
  return web ? `https://${web[1]}/${web[2]}` : undefined
}

/** Where someone finishes a pull request for `branch`, on the hosts whose addresses are known. */
export function pullPage(site: string, branch: string) {
  const host = new URL(site).hostname
  const name = encodeURIComponent(branch)
  if (host.includes("github")) return `${site}/compare/${name}?expand=1`
  if (host.includes("gitlab")) return `${site}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${name}`
  if (host === "bitbucket.org") return `${site}/pull-requests/new?source=${name}`
  return undefined
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Environment.node, Location.node, AppProcess.node],
})
