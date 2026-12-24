import { describe, expect, test } from "bun:test"
import { type LLMRequest, Message } from "@hittab/ai/effect"
import { ChatCompletions } from "@hittab/ai/apis"
import { TestLLM } from "@hittab/ai/testing"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { LayerNodePlatform } from "@hittab/core/effect/app-node-platform"
import { Watcher } from "@hittab/core/filesystem/watcher"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { Model } from "@hittab/core/model"
import { ProgressPlugin } from "@hittab/core/plugin/progress"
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

const llmLayer = TestLLM.layer({ fallback: TestLLM.text("The login page is half finished.", "work") })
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

const chat = Effect.fnUntraced(function* (directory: string, id: string, parentID?: Session.ID) {
  const sessions = yield* Session.Service
  const input = {
    // A titled chat asks its AI for nothing but the work.
    title: "Shop",
    model: Model.Ref.make({ id: Model.ID.make(id), providerID: Provider.ID.make("test") }),
  }
  return yield* sessions.create(parentID ? { ...input, parentID } : { ...input, location: { directory: AbsolutePath.make(directory) } })
})

const say = Effect.fnUntraced(function* (sessionID: Session.ID, text: string) {
  const sessions = yield* Session.Service
  yield* sessions.prompt({ sessionID, text })
  yield* sessions.wait(sessionID)
})

const list = (...todos: ReadonlyArray<readonly [string, string]>) =>
  TestLLM.toolCall("todo", "todowrite", { todos: todos.map(([content, status]) => ({ content, status })) })

/** The record the latest request carried, as its AI reads it. */
const told = Effect.gen(function* () {
  const llm = yield* TestLLM.Test
  return record((yield* llm.requests()).at(-1)!)
})
const record = (request: LLMRequest) =>
  request.messages.map((message) => Message.text(message)).find((text) => text.includes("<project_progress>"))

describe("project progress", () => {
  it.live("tells the next chat, on another AI, what was done and what is left", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service

      const first = yield* chat(directory, "first-ai")
      yield* llm.push(list(["Build the login page", "in_progress"], ["Set up the database", "completed"], ["Add <tests>", "pending"]))
      yield* say(first.id, "Build my shop. The key is sk-test-abcdefgh1234567890abcdefgh")
      expect(yield* told).toBeUndefined()

      const second = yield* chat(directory, "second-ai")
      yield* say(second.id, "Carry on")
      const text = yield* told
      expect(text).toContain("Being worked on:\n- Build the login page")
      expect(text).toContain("Left to do:\n- Add &lt;tests&gt;")
      expect(text).toContain("Done:\n- Set up the database")
      expect(text).toContain('first-ai. The user asked: "Build my shop. The key is [hidden]"')
      expect(text).toContain('The AI\'s last reply ended: "The login page is half finished."')
      expect(text).not.toContain("Carry on")
      const messages = yield* sessions.messages({ sessionID: second.id, order: "asc" })
      expect(messages.filter((message) => message.type === "synthetic").map((message) => message.description)).toEqual([
        "Remembered this project: 1 done, 2 left",
      ])

      // The second AI finishes an item the first one left, and the third hears it once.
      yield* llm.push(list(["build the login page.", "completed"], ["Add <tests>", "cancelled"]))
      yield* say(second.id, "Finish it")
      const third = yield* chat(directory, "third-ai")
      yield* say(third.id, "What now?")
      const later = yield* told
      expect(later).toContain("Done:\n- build the login page.\n- Set up the database")
      expect(later).not.toContain("Left to do")
      expect(later).not.toContain("tests")
    }),
  )

  it.live("says when the last request was never answered, and keeps projects and subagents apart", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const other = (yield* tmpdirScoped()).path
      const sessions = yield* Session.Service

      const first = yield* chat(directory, "first-ai")
      const helper = yield* chat(directory, "first-ai", first.id)
      yield* say(helper.id, "Search for the date parser")
      yield* sessions.wait(first.id)
      expect(yield* told).toBeUndefined()
      // Like a chat whose usage ran out before the AI answered.
      yield* sessions.prompt({ sessionID: first.id, text: "Fix the date parser", resume: false })

      yield* say((yield* chat(other, "second-ai")).id, "Hello")
      expect(yield* told).toBeUndefined()

      yield* say((yield* chat(directory, "second-ai")).id, "Carry on")
      const text = yield* told
      expect(text).toContain('"Fix the date parser". The last request was never answered.')
      expect(text).not.toContain("Search for")
    }),
  )

  it.live("remembers nothing while the setting is off", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      yield* Effect.promise(() => Bun.write(path.join(directory, "hittab.json"), JSON.stringify({ project_memory: false })))
      yield* say((yield* chat(directory, "first-ai")).id, "Build my shop")
      yield* say((yield* chat(directory, "second-ai")).id, "Carry on")
      expect(yield* told).toBeUndefined()
    }),
  )

  it.live("shows and clears what it remembers with /progress, and forgets deleted chats", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const first = yield* chat(directory, "first-ai")
      yield* llm.push(list(["Build the login page", "in_progress"]))
      yield* say(first.id, "Build my shop")

      yield* sessions.command({ sessionID: first.id, command: "progress", text: "" })
      yield* sessions.wait(first.id)
      expect(yield* told).toContain("Being worked on:\n- Build the login page")

      yield* sessions.remove(first.id)
      const second = yield* chat(directory, "second-ai")
      yield* say(second.id, "Plan the checkout")
      expect(yield* told).toBeUndefined()

      yield* sessions.command({ sessionID: second.id, command: "progress", text: "clear" })
      yield* say((yield* chat(directory, "third-ai")).id, "Hello")
      expect(yield* told).toBeUndefined()
    }),
  )
})

test("a chat drops its own unfinished items by leaving them out, and nobody else's", () => {
  const [mine, theirs] = [Session.ID.make("ses_mine"), Session.ID.make("ses_theirs")]
  const item = (content: string, status: "pending" | "completed", session: Session.ID) => ({ content, status, session, at: 1 })
  expect(
    ProgressPlugin.merge(
      [item("Old plan", "pending", mine), item("Finished", "completed", mine), item("Theirs", "pending", theirs)],
      [
        { content: "New plan", status: "pending" },
        { content: "New plan", status: "in_progress" },
      ],
      mine,
      2,
    ),
  ).toEqual([
    item("Finished", "completed", mine),
    item("Theirs", "pending", theirs),
    { content: "New plan", status: "in_progress", session: mine, at: 2 },
  ])
})
