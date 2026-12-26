export * as ProjectClone from "./clone.js"

import path from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { FSUtil } from "@hittab/util/fs-util"
import { Global } from "@hittab/util/global"
import { AppProcess } from "@hittab/util/process"
import { Repository } from "../repository.js"
import { gitExecutable } from "../util/git-executable.js"

/** Why a repository wasn't copied here, in words for a person. */
export class CloneError extends Schema.TaggedError<CloneError>()("Project.CloneError", {
  message: Schema.String,
}) {}

export interface Interface {
  /** Copies the repository into a new folder of its own, in the person's HitTab folder, and answers with that folder. */
  readonly clone: (remote: string) => Effect.Effect<string, CloneError>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/ProjectClone") {}

/** What Git says can repeat the address, with a password somebody put in it. */
const withoutPasswords = (text: string) => text.replace(/(\w+:\/\/)[^\s/@]*@/g, "$1")

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const processes = yield* AppProcess.Service
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service

    return Service.of({
      clone: Effect.fn("ProjectClone.clone")(function* (remote) {
        const reference = Repository.parse(remote)
        if (!reference || !Repository.isRemote(reference))
          return yield* new CloneError({
            message: "That isn't a Git link. Paste one like https://github.com/owner/project.",
          })
        const parent = path.join(global.home, "HitTab")
        yield* fs
          .ensureDir(parent)
          .pipe(Effect.mapError(() => new CloneError({ message: `The folder ${parent} couldn't be made.` })))
        // A folder that is already there is never written into.
        const free = yield* Effect.findFirst(
          Array.from({ length: 50 }, (_, index) =>
            path.join(parent, index === 0 ? reference.repo : `${reference.repo}-${index + 1}`),
          ),
          (directory) => fs.existsSafe(directory).pipe(Effect.map((exists) => !exists)),
        )
        if (free._tag === "None")
          return yield* new CloneError({ message: `${parent} already has many copies of ${reference.repo}.` })
        const directory = free.value
        const result = yield* processes
          .run(
            ChildProcess.make(gitExecutable(), ["clone", "--", reference.remote, directory], {
              cwd: parent,
              extendEnv: true,
              env: {
                // Nobody can answer a question asked in a hidden terminal.
                GIT_TERMINAL_PROMPT: "0",
                // Other kinds of address can start programs or read this computer's folders.
                GIT_ALLOW_PROTOCOL: "https:http:ssh:git",
              },
              stdin: "ignore",
            }),
          )
          .pipe(
            Effect.timeout("20 minutes"),
            Effect.mapError(
              (error) =>
                new CloneError({
                  message: error._tag === "TimeoutError" ? "It took too long." : "Git didn't start. Is it installed?",
                }),
            ),
          )
        if (result.exitCode === 0) return directory
        const said = withoutPasswords(result.stderr.toString("utf8")).trim().split("\n")
        return yield* new CloneError({
          message:
            said.filter((line) => /^(fatal|error|remote|ssh)\b/i.test(line)).join("\n") || said.at(-1) || "Git failed.",
        })
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [AppProcess.node, FSUtil.node, Global.node] })
