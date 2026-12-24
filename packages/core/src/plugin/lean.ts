export * as LeanPlugin from "./lean.js"

import { SystemPart } from "@hittab/ai/effect"
import { define } from "@hittab/plugin/effect/plugin"
import type { SessionRequest } from "@hittab/plugin/effect/session"
import type { Session } from "@hittab/schema/session"
import { Effect, Option, Schema } from "effect"
import { ConfigLean } from "@hittab/schema/config/lean"
import { Config } from "../config.js"
import AUDIT from "./lean/audit.txt"
import DEBT from "./lean/debt.txt"
import REVIEW from "./lean/review.txt"
import RULES from "./lean/rules.txt"

type Level = ConfigLean.Level
const decodeLevel = Schema.decodeUnknownOption(ConfigLean.Level)

const USAGE = "Usage: /lean [off | lite | full | ultra]"

const extra: { readonly [key in Exclude<Level, "off">]: string } = {
  lite: "\nBuild what was asked even when something smaller would do, and name the smaller option in one line so the user can choose it.\n",
  full: "",
  ultra:
    "\nBefore you build, question each part of the request that the need doesn't justify, and offer the smaller version. Build it as asked if the user still wants it.\n",
}

/**
 * Lean mode asks every AI for the smallest change that fully works. The `lean` setting is the level new chats start
 * at, and `/lean` changes one chat. Adapted from Ponytail; see `lean/LICENSE`.
 */
export const Plugin = define({
  id: "hittab.lean",
  effect: Effect.fn("LeanPlugin")(function* (ctx) {
    const config = yield* Config.Service
    const key = (sessionID: Session.ID) => `session:${sessionID}`

    // A subagent works at the level of the chat that started it.
    const level = (sessionID: Session.ID): Effect.Effect<Level> =>
      Effect.gen(function* () {
        const own = decodeLevel(yield* ctx.storage.get(key(sessionID)))
        if (Option.isSome(own)) return own.value
        const session = yield* ctx.session.get({ sessionID }).pipe(Effect.option)
        if (Option.isSome(session) && session.value.parentID) return yield* level(session.value.parentID)
        return Config.latest(yield* config.entries(), "lean") ?? "full"
      })

    const add = (event: SessionRequest) =>
      Effect.gen(function* () {
        const current = yield* level(event.sessionID)
        if (current === "off") return
        event.system.push(SystemPart.make(fill(RULES.trim(), { level: current, extra: extra[current] })))
      })
    // Compaction and generate repeat the chat's request, so they keep the same text to reuse the provider's cache.
    yield* ctx.session.hook("context", add)
    yield* ctx.session.hook("compaction", add)
    yield* ctx.session.hook("generate", add)

    yield* ctx.session.hook("prompt", (event) =>
      /^\s*(stop lean mode|normal mode)[\s.!]*$/i.test(event.prompt.text)
        ? ctx.storage.set(key(event.sessionID), "off")
        : Effect.void,
    )

    yield* ctx.command.transform((editor) => {
      editor.add({
        name: "lean",
        description: "how hard the AI looks for the smallest change that works [off|lite|full|ultra]",
        execute: (input) =>
          Effect.gen(function* () {
            const text = input.prompt.text.trim().toLowerCase()
            const wanted = Option.getOrUndefined(decodeLevel(text))
            if (text !== "" && !wanted) return yield* Effect.fail(new Error(USAGE))
            if (wanted) yield* ctx.storage.set(key(input.sessionID), wanted)
            const current = yield* level(input.sessionID)
            yield* ctx.session.synthetic({
              sessionID: input.sessionID,
              text: `Lean mode is ${current} in this chat.${current === "off" ? " Stop following the lean_mode rules." : ""}`,
              description: `Lean mode: ${current}`,
              resume: false,
            })
          }).pipe(Effect.asVoid),
      })
      for (const [name, description, template] of [
        ["lean-review", "find bugs and needless code in a change [commit|branch|pr]", REVIEW],
        ["lean-audit", "find code this project doesn't need [folder]", AUDIT],
        ["lean-debt", "list the shortcuts left in this project [folder]", DEBT],
      ] as const)
        editor.add({
          name,
          description,
          execute: (input) =>
            ctx.session
              .prompt({
                ...input.prompt,
                sessionID: input.sessionID,
                text: fill(template.trim(), { target: input.prompt.text.trim() }),
                delivery: input.delivery,
              })
              .pipe(Effect.asVoid),
        })
    })
  }),
})

function fill(template: string, values: { readonly [key: string]: string }) {
  return template.replace(/\$\{(\w+)\}/g, (match, name: string) => values[name] ?? match)
}
