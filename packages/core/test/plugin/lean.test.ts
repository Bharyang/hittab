import { describe, expect } from "bun:test"
import type { LLMRequest } from "@hittab/ai/effect"
import { ChatCompletions } from "@hittab/ai/apis"
import { TestLLM } from "@hittab/ai/testing"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { LayerNodePlatform } from "@hittab/core/effect/app-node-platform"
import { Watcher } from "@hittab/core/filesystem/watcher"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { Model } from "@hittab/core/model"
import { Provider } from "@hittab/core/provider"
import { AbsolutePath } from "@hittab/core/schema"
import { Session } from "@hittab/core/session"
import { SessionRunnerModel } from "@hittab/core/session/runner/model"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Global } from "@hittab/util/global"
import { Effect, Layer } from "effect"
import path from "path"
import { languageModel } from "../../../ai/test/lib/model"
import { tempGlobalLayer } from "../fixture/global"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const llmLayer = TestLLM.layer({ fallback: TestLLM.text("Done.", "work") })
const it = testEffect(
  Layer.merge(
    llmLayer,
    AppNodeBuilder.build(LayerNode.group([Session.node, LocationServiceMap.node]), [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      LayerNodePlatform.aiClient.replace(llmLayer),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, {
          select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
          resolve: (session) =>
            Effect.succeed(
              SessionRunnerModel.resolved(
                languageModel({
                  id: session.model?.id ?? "first-ai",
                  provider: "test",
                  api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1", metadataKey: "openai" }),
                }),
                {
                  capabilities: { tools: true, input: ["text"], output: ["text"] },
                  cost: [],
                  limit: { context: 200_000, output: 32_000 },
                },
              ),
            ),
        }),
      ),
    ]),
  ),
)

const chat = Effect.fnUntraced(function* (directory: string, parentID?: Session.ID) {
  const sessions = yield* Session.Service
  const input = {
    model: Model.Ref.make({ id: Model.ID.make("first-ai"), providerID: Provider.ID.make("test") }),
  }
  return (yield* sessions.create(parentID ? { ...input, parentID } : { ...input, location: { directory: AbsolutePath.make(directory) } })).id
})

/** Sends a message and returns the level its AI was told, with the request's system text. */
const say = Effect.fnUntraced(function* (sessionID: Session.ID, text: string) {
  const sessions = yield* Session.Service
  const llm = yield* TestLLM.Test
  yield* sessions.prompt({ sessionID, text })
  yield* sessions.wait(sessionID)
  const system = systemText((yield* llm.requests()).at(-1)!)
  return { level: /<lean_mode level="(\w+)">/.exec(system)?.[1], system }
})
const systemText = (request: LLMRequest) => request.system.map((part) => part.text).join("\n")

const run = Effect.fnUntraced(function* (sessionID: Session.ID, command: string, text = "") {
  const sessions = yield* Session.Service
  yield* sessions.command({ sessionID, command, text })
  yield* sessions.wait(sessionID)
})

describe("lean", () => {
  it.live("asks every AI for the smallest change, at the level set for the chat", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const other = (yield* tmpdirScoped()).path
      const first = yield* chat(directory)
      const start = yield* say(first, "Hello")
      expect(start.level).toBe("full")
      expect(start.system).toContain("Never cut: checks on input from outside")
      expect(start.system.split("<lean_mode")[1]).not.toContain("${")

      yield* run(first, "lean", "ultra")
      expect((yield* say(first, "Hello")).system).toContain("question each part of the request")
      expect((yield* say(yield* chat(directory, first), "Search")).level).toBe("ultra")
      expect((yield* say(yield* chat(directory), "Hello")).level).toBe("full")

      expect((yield* say(first, "Stop lean mode.")).level).toBeUndefined()
      expect((yield* say(first, "Hello")).level).toBeUndefined()

      yield* Effect.promise(() => Bun.write(path.join(other, "hittab.json"), JSON.stringify({ lean: "lite" })))
      expect((yield* say(yield* chat(other), "Hello")).level).toBe("lite")

      expect(yield* Effect.flip(run(first, "lean", "extreme"))).toBeDefined()
    }),
  )

  it.live("passes what to review to the AI", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const id = yield* chat((yield* tmpdirScoped()).path)
      yield* run(id, "lean-review", "the login branch")
      const [message] = (yield* sessions.messages({ sessionID: id, order: "asc" })).filter((item) => item.type === "user")
      expect(message?.text).toContain("What to review: the login branch\n")
    }),
  )
})
