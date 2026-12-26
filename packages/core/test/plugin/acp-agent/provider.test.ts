import { expect } from "bun:test"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { AISDK } from "@hittab/core/aisdk"
import { Model } from "@hittab/core/model"
import { Plugin } from "@hittab/core/plugin"
import { PluginHost } from "@hittab/core/plugin/host"
import { ID, make } from "@hittab/core/plugin/provider/acp-agent/index"
import type { KnownAgents } from "@hittab/core/plugin/provider/acp-agent/known"
import type { AssertInput } from "@hittab/plugin/permission"
import { Tool } from "@hittab/schema/tool"
import { Effect } from "effect"
import path from "node:path"
import { testEffect } from "../../lib/effect"
import { PluginTestLayer } from "../fixture"

const it = testEffect(PluginTestLayer)
const agent = (id: string): KnownAgents.Agent => ({ id, name: id, program: id, args: [], login: `${id} login` })

const start = Effect.fnUntraced(function* (allows: (input: AssertInput) => boolean) {
  const host = yield* PluginHost.make(yield* Plugin.Service, "test")
  const session = yield* host.session.create({})
  const asked: string[] = []
  const plugin = make(
    (item) =>
      item.id === "fake" ? { file: process.execPath, args: [path.join(import.meta.dir, "fake-agent.ts")] } : undefined,
    [agent("fake"), agent("missing")],
  )
  yield* plugin.effect({
    ...host,
    permission: {
      ...host.permission,
      assert: (input) => {
        asked.push(`${input.action} ${input.resources.join()}`)
        return allows(input) ? Effect.void : Effect.fail(new Tool.Error({ message: "No" }))
      },
    },
  })
  const models = (yield* Model.Service).available
  const listed = (yield* models()).filter((model) => model.providerID === ID)
  const say = Effect.fnUntraced(function* (text: string, kind = "primary") {
    const language = yield* (yield* AISDK.Service).language(listed[0]!)
    return yield* Effect.promise(async () => {
      const { stream } = await language.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text }] }],
        headers: { "x-hittab-session-id": session.id, "x-hittab-acp-kind": kind, "x-hittab-acp-agent": "build" },
      })
      const parts: LanguageModelV3StreamPart[] = []
      const problem = await (async () => {
        for await (const part of stream) parts.push(part)
      })().catch((error: Error) => error.message)
      return problem ?? parts.flatMap((part) => (part.type === "text-delta" ? [part.delta] : [])).join("")
    })
  })
  return { asked, listed, say }
})

it.live("lists only installed agents, and asks before one starts and before it changes a file", () =>
  Effect.gen(function* () {
    const t = yield* start(() => true)
    expect(t.listed.map((model) => model.name)).toEqual(["fake"])
    expect(yield* t.say("change it")).toBe("chose yes")
    expect(t.asked).toEqual(["external_agent fake", "edit a.txt"])
    // The chat no longer shows that answer, so it starts again, without asking again.
    expect(yield* t.say("hello")).toBe("auto|hello")
    expect(t.asked).toHaveLength(2)
  }),
)

it.live("a refusal keeps the agent from starting", () =>
  Effect.gen(function* () {
    const t = yield* start(() => false)
    expect(yield* t.say("hello")).toBe("fake wasn't started, because you didn't allow it.")
  }),
)

it.live("names a chat without starting an agent, and does no other work in the background", () =>
  Effect.gen(function* () {
    const t = yield* start(() => true)
    expect(yield* t.say("Fix  the\nlogin page", "title")).toBe("Fix the login page")
    expect(yield* t.say("shorten this", "compaction")).toContain("only answers in a chat")
    expect(t.asked).toEqual([])
  }),
)
