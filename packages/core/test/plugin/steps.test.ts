import { describe, expect, test } from "bun:test"
import { AIError, Message } from "@hittab/ai/effect"
import { ChatCompletions } from "@hittab/ai/apis"
import { TestLLM } from "@hittab/ai/testing"
import { Agent } from "@hittab/core/agent"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { LayerNodePlatform } from "@hittab/core/effect/app-node-platform"
import { Watcher } from "@hittab/core/filesystem/watcher"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { Model } from "@hittab/core/model"
import { StepsPlugin } from "@hittab/core/plugin/steps"
import { jargon } from "@hittab/core/plugin/steps/jargon"
import { Provider } from "@hittab/core/provider"
import { AbsolutePath } from "@hittab/core/schema"
import { Session } from "@hittab/core/session"
import { SessionRunnerModel } from "@hittab/core/session/runner/model"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Global } from "@hittab/util/global"
import { Deferred, Effect, Layer, Stream } from "effect"
import { languageModel } from "../../../ai/test/lib/model"
import { tempGlobalLayer } from "../fixture/global"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const llmLayer = TestLLM.layer({ fallback: TestLLM.text("All of it works.", "work") })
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
          resolve: () =>
            Effect.succeed(
              SessionRunnerModel.resolved(
                languageModel({
                  id: "steps",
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

const chat = Effect.fnUntraced(function* (input: { agent?: string; parentID?: Session.ID } = {}) {
  const sessions = yield* Session.Service
  const shared = {
    // A titled chat asks its AI for nothing but the work.
    title: "Shop",
    agent: Agent.ID.make(input.agent ?? "build"),
    model: Model.Ref.make({ id: Model.ID.make("steps"), providerID: Provider.ID.make("test") }),
  }
  if (input.parentID) return yield* sessions.create({ ...shared, parentID: input.parentID })
  return yield* sessions.create({ ...shared, location: { directory: AbsolutePath.make((yield* tmpdirScoped()).path) } })
})

const say = Effect.fnUntraced(function* (sessionID: Session.ID, text: string) {
  const sessions = yield* Session.Service
  yield* sessions.prompt({ sessionID, text })
  yield* sessions.wait(sessionID)
})

let calls = 0
const list = (...todos: ReadonlyArray<readonly [string, string]>) =>
  TestLLM.toolCall(`list-${calls++}`, "todowrite", { todos: todos.map(([content, status]) => ({ content, status })) })
const look = () => TestLLM.toolCall(`look-${calls++}`, "missing_tool", {})

/** What the AI was told about its steps, one entry for each request it was sent. */
const told = Effect.fnUntraced(function* () {
  const llm = yield* TestLLM.Test
  return (yield* llm.requests()).map((request) =>
    request.messages.map((message) => Message.text(message)).filter((text) => /steps/.test(text) && text.startsWith("<system-update>")),
  )
})

/** How often each request asked the AI for a word to the user. */
const asked = Effect.fnUntraced(function* () {
  const llm = yield* TestLLM.Test
  return (yield* llm.requests()).map(
    (request) => request.messages.filter((message) => Message.text(message).includes("hasn't heard from you")).length,
  )
})

/** The words each request said the user can't follow, one entry for each note about them. */
const strange = Effect.fnUntraced(function* () {
  const llm = yield* TestLLM.Test
  return (yield* llm.requests()).map((request) =>
    request.messages.flatMap((message) => /can't follow what you wrote last.*it says (.*)\.$/m.exec(Message.text(message))?.[1] ?? []),
  )
})

/** A step that works until it is released, so that the user can do something meanwhile. */
const busy = Effect.fnUntraced(function* () {
  const working = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const held = Stream.fromEffect(Deferred.succeed(working, undefined).pipe(Effect.andThen(Deferred.await(release))))
  return {
    step: held.pipe(Stream.flatMap(() => Stream.fromIterable(look()))),
    working: Deferred.await(working),
    release: Deferred.succeed(release, undefined),
  }
})

/** What the AI was told right before a message of the user. */
const before = Effect.fnUntraced(function* (said: string) {
  const llm = yield* TestLLM.Test
  const texts = (yield* llm.requests()).at(-1)!.messages.map((message) => Message.text(message))
  return texts[texts.indexOf(said) - 1] ?? ""
})

const reports = Effect.fnUntraced(function* (sessionID: Session.ID) {
  const sessions = yield* Session.Service
  const messages = yield* sessions.messages({ sessionID, order: "asc" })
  return messages.flatMap((message) => (message.type === "synthetic" && message.description ? [message.description] : []))
})

/** A step that says something to the user and carries on working. */
const speak = (text: string) => [...TestLLM.text(text, `said-${calls++}`).slice(0, -1), ...look()]

describe("steps", () => {
  it.live("sends the AI back to steps it left open until they are done", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      yield* llm.push(
        list(["Look at how paying works now", "completed"], ["Let customers pay by card", "in_progress"], ["Try <it>", "pending"]),
        TestLLM.text("Customers can pay by card now. The rest is still to do.", "early"),
        list(["Look at how paying works now", "completed"], ["Let customers pay by card", "completed"], ["Try <it>", "in_progress"]),
        TestLLM.text("Ticked off.", "early"),
        list(["Look at how paying works now", "completed"], ["Let customers pay by card", "completed"], ["Try <it>", "completed"]),
      )
      yield* say(session.id, "Add card payments")

      const messages = yield* sessions.messages({ sessionID: session.id, order: "asc" })
      expect(messages.flatMap((message) => (message.type === "synthetic" ? [message.description] : []))).toEqual([
        "Not ticked off yet: Let customers pay by card, and 1 more. Going back to it.",
        "Not ticked off yet: Try <it>. Going back to it.",
      ])
      // It all happened in one go, so the chat never looked finished in between.
      expect(messages.filter((message) => message.type === "idle")).toHaveLength(1)
      expect((yield* told()).at(-1)![0]).toContain(
        "- [done] Look at how paying works now\n- [doing now] Let customers pay by card\n- [open] Try &lt;it&gt;\n",
      )
    }),
  )

  it.live("asks once about the same open steps, and again after the next message", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      yield* llm.push(list(["Connect the bank", "in_progress"]), TestLLM.text("The bank's site is down.", "stuck"))
      yield* say(session.id, "Connect my bank")
      expect((yield* told()).map((texts) => texts.length)).toEqual([0, 0, 1])

      yield* llm.push(list(["Connect the bank", "in_progress"]))
      yield* say(session.id, "Try again")
      // The message itself comes with the steps that are still open.
      expect((yield* told()).map((texts) => texts.length)).toEqual([0, 0, 1, 2, 2, 3])
      // A new request without steps of its own isn't sent back to the old ones.
      yield* say(session.id, "Thanks")
      expect(yield* told()).toHaveLength(7)
      expect(yield* before("Thanks")).toContain("You ended your turn with steps still open")
    }),
  )

  it.live("keeps the open steps when a message cuts in, and asks for one that got lost", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const { step, working, release } = yield* busy()
      yield* llm.push(
        list(["Show the cart", "in_progress"], ["Take the payment", "pending"], ["Check it on a phone", "pending"]),
        step,
        list(
          ["Make the menu glass", "in_progress"],
          ["show the cart.", "pending"],
          ["Check it all on a phone, the glass too", "pending"],
        ),
        list(["Make the menu glass", "completed"], ["Show the cart", "completed"], ["Take the payment", "completed"]),
      )
      yield* sessions.prompt({ sessionID: session.id, text: "Build the shop" })
      yield* working
      yield* sessions.prompt({ sessionID: session.id, text: "Make the menu glass" })
      yield* release
      yield* sessions.wait(session.id)

      expect(yield* before("Build the shop")).not.toContain("<system-update>")
      const note = yield* before("Make the menu glass")
      expect(note).toContain("while you were working on what they asked before")
      expect(note).toContain("- [doing now] Show the cart\n- [open] Take the payment\n- [open] Check it on a phone\n")
      const lost = (yield* told()).at(-1)!.filter((text) => text.includes("your new list no longer has them"))
      expect(lost).toHaveLength(1)
      // A step that only grew is still there.
      expect(lost[0]).toContain("them:\n- [open] Take the payment\nIf you finished")
    }),
  )

  it.live("goes back to the open steps after a message that waited in line", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const { step, working, release } = yield* busy()
      yield* llm.push(
        list(["Show the cart", "in_progress"]),
        step,
        TestLLM.text("I had a look at the cart.", "early"),
        TestLLM.text("The menu is glass now.", "menu"),
        list(["Show the cart", "completed"]),
      )
      yield* sessions.prompt({ sessionID: session.id, text: "Build the shop" })
      yield* working
      yield* sessions.prompt({ sessionID: session.id, text: "Make the menu glass", delivery: "queue" })
      yield* release
      yield* sessions.wait(session.id)

      expect(yield* before("Make the menu glass")).toContain("- [doing now] Show the cart\n")
      expect(yield* reports(session.id)).toEqual(["Not ticked off yet: Show the cart. Going back to it."])
    }),
  )

  it.live("tells the AI what the user stopped, and leaves it to them to go on", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const { step, working } = yield* busy()
      yield* llm.push(list(["Show the cart", "in_progress"]), step)
      yield* sessions.prompt({ sessionID: session.id, text: "Build the shop" })
      yield* working
      yield* sessions.interrupt(session.id)
      yield* sessions.wait(session.id)
      yield* say(session.id, "Make the menu glass")

      const note = yield* before("Make the menu glass")
      expect(note).toContain("The user pressed Stop")
      expect(note).toContain("- [doing now] Show the cart\n")
      expect(yield* reports(session.id)).toEqual([])
    }),
  )

  it.live("finishes work that broke off with an error after the next message", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const refused = new AIError({ reason: new AIError.InvalidRequest({ message: "Refused" }) })
      yield* llm.push(list(["Show the cart", "in_progress"]), TestLLM.failAfter(refused))
      yield* say(session.id, "Build the shop").pipe(Effect.ignore)
      yield* llm.push(TestLLM.text("The menu is glass now.", "menu"), list(["Show the cart", "completed"]))
      yield* say(session.id, "Make the menu glass")

      expect(yield* before("Make the menu glass")).toContain("Your work broke off with an error")
      expect(yield* reports(session.id)).toEqual(["Not ticked off yet: Show the cart. Going back to it."])
    }),
  )

  it.live("begins anew once every step was done", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      yield* llm.push(list(["Show the cart", "completed"]))
      yield* say(session.id, "Build the shop")
      yield* say(session.id, "Make the menu glass")
      expect((yield* told()).flat()).toEqual([])
    }),
  )

  for (const [name, input, reply] of [
    ["a question for the user", {}, "I can use Stripe or PayPal.\n\nWhich one do you want?\n- Stripe\n- PayPal"],
    ["a plan the user has to accept", { agent: "plan" }, "That's the plan."],
  ] as const)
    it.live(`leaves steps open for ${name}`, () =>
      Effect.gen(function* () {
        const session = yield* chat(input)
        const llm = yield* TestLLM.Test
        yield* llm.push(list(["Let customers pay by card", "pending"]), TestLLM.text(reply, "asks"))
        yield* say(session.id, "Add card payments")
        expect(yield* told()).toEqual([[], []])
      }),
    )

  it.live("leaves a subagent alone", () =>
    Effect.gen(function* () {
      const parent = yield* chat()
      const child = yield* chat({ parentID: parent.id })
      const llm = yield* TestLLM.Test
      yield* llm.push(look(), look(), look(), list(["Find the page", "pending"]), TestLLM.text("Found it.", "found"))
      yield* say(child.id, "Find the page")
      expect((yield* told()).flat()).toEqual([])
    }),
  )

  it.live("tells the AI when it works without steps, and when they didn't change for long", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const steps = [["Make the menu open on phones", "in_progress"]] as const
      yield* llm.push(look(), look(), look(), list(...steps), ...Array.from({ length: 9 }, look), list([steps[0][0], "completed"]))
      yield* say(session.id, "Fix the menu")

      const texts = yield* told()
      // Two looks around are fine. The third request and later ones carry the note.
      expect(texts.map((x) => x.length)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2])
      expect(texts[2]![0]).toContain("this request has no steps")
      expect(texts[9]![1]).toContain("none was ticked off for a while:\n- [doing now] Make the menu open on phones")
    }),
  )

  it.live("asks the AI for a word to the user after four silent steps", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const steps = [["Make the menu open on phones", "in_progress"]] as const
      yield* llm.push(
        list(...steps),
        look(),
        look(),
        look(),
        speak("The menu opens on phones again. I'm trying it on a tablet next."),
        look(),
        look(),
        look(),
        look(),
        list([steps[0][0], "completed"]),
      )
      yield* say(session.id, "Fix the menu")
      // The fifth request asks, the AI answers with a word, and the count starts over.
      expect(yield* asked()).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2])
    }),
  )

  it.live("stops asking an AI that stays silent, and takes the opening of a list for a word", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const todos = [{ content: "Make the menu open on phones", status: "in_progress" }]
      yield* llm.push(
        ...Array.from({ length: 3 }, look),
        TestLLM.toolCall("opening", "todowrite", { intro: "I'll make the menu open on phones.", todos }),
        ...Array.from({ length: 18 }, look),
        list(["Make the menu open on phones", "completed"]),
      )
      yield* say(session.id, "Fix the menu")
      const counts = yield* asked()
      expect(counts.slice(0, 8)).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
      expect(counts[8]).toBe(1)
      expect(counts.at(-1)).toBe(3)
    }),
  )

  it.live("tells the AI which of its words the user can't follow, for as long as it keeps slipping back", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      yield* llm.push(
        speak("Deploy #12 is running. I'll verify the endpoint next."),
        speak("The migration ran, and the endpoint answers."),
        look(),
        speak("The endpoint is cached now."),
        look(),
        look(),
        TestLLM.toolCall("compile", "missing_tool", { description: "Check the syntax and compile the page" }),
        TestLLM.text("The shop is open: 9 tests pass and `ShopController.php` is in place.", "open"),
      )
      yield* say(session.id, "Open my shop")
      const first = '"Deploy #12", "endpoint"'
      const second = '"endpoint", "cached"'
      const third = '"syntax", "compile"'
      expect(yield* strange()).toEqual([
        [],
        [first],
        [first],
        [first],
        [first, second],
        [first, second],
        [first, second],
        [first, second, third],
      ])

      // What the AI wrote last also counts when the user comes back.
      yield* say(session.id, "Thanks")
      expect((yield* strange()).at(-1)).toEqual([first, second, third, '"9 tests", "ShopController.php"'])
    }),
  )

  it.live("asks for the list again when the user can't follow its steps", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const plain = ["Let customers pay by card", "in_progress"] as const
      yield* llm.push(
        list(["Implement the payment endpoint", "in_progress"], ["Compile, then deploy it", "pending"]),
        list(plain, ["Put it on the website", "pending"]),
        // Nobody needs another list once everything is done.
        list(["Implement the payment endpoint", "completed"], ["Compile, then deploy it", "completed"]),
      )
      yield* say(session.id, "Let people pay by card")
      const results = (yield* llm.requests()).at(-1)!.messages.flatMap((message) =>
        message.content.flatMap((part) => (part.type === "tool-result" ? [JSON.stringify(part.result)] : [])),
      )
      expect(results.map((result) => /can't follow this list.*it says (.*?)\. Unless/.exec(result)?.[1]?.replaceAll("\\", "") ?? "")).toEqual([
        '"endpoint", "Compile", "deploy"',
        "",
        "",
      ])
    }),
  )

  it.live("lets the AI use the user's own words, and a subagent any", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const child = yield* chat({ parentID: session.id })
      const llm = yield* TestLLM.Test
      const answer = () => speak("The endpoint answers again, and the migration ran.")
      yield* llm.push(answer())
      yield* say(session.id, "Why does the endpoint fail after the migration?")
      yield* llm.push(answer())
      yield* say(child.id, "Look at it")
      expect((yield* strange()).flat()).toEqual([])
    }),
  )

  it.live("repeats the steps in full after the chat was shortened halfway", () =>
    Effect.gen(function* () {
      const session = yield* chat()
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const { step, working, release } = yield* busy()
      yield* llm.push(
        list(["Look at the menu", "completed"], ["Make the menu open on phones", "in_progress"]),
        step,
        TestLLM.text("## Objective\n- Fix the menu", "summary"),
        look(),
        list(["Look at the menu", "completed"], ["Make the menu open on phones", "completed"]),
      )
      yield* sessions.prompt({ sessionID: session.id, text: "Fix the menu" })
      yield* working
      yield* sessions.compact({ sessionID: session.id })
      yield* release
      yield* sessions.wait(session.id)

      const texts = yield* told()
      expect(texts.map((x) => x.length)).toEqual([0, 0, 0, 1, 1, 1])
      expect(texts[3]![0]).toContain(
        "exactly as the user sees them:\n- [done] Look at the menu\n- [doing now] Make the menu open on phones\n",
      )
    }),
  )
})

for (const [text, words] of [
  ["Deploy **#12** is live, 9 tests / 41 assertions pass.", ["Deploy", "Deploy #12", "9 tests", "assertions"]],
  ["I fixed `saveCart()` in src/cart.ts, it returned a 500 error.", ["saveCart()", "src/cart.ts", "500 error"]],
  ["Die Migration lief durch, das Backend ist deployed.", ["Migration", "Backend", "deployed"]],
  ["The API routes store embeddings now, so I'll rerun it.", ["API routes", "embeddings", "rerun"]],
  ["People can log in on an iPhone, fill a basket and pay $500 with 3 test cards at https://example.com/api/index.php.", []],
  ["Run this, then open C:\\Shop\\prices.xlsx:\n```\nnpm run build && node server.js\n```", []],
  ["The deploy job waits for the production build.", ["deploy", "deploy job", "production build"]],
  ["A room-level tool scope is enforced end to end.", ["room-level", "tool scope", "enforced", "end to end"]],
  ["The tool scope is saved, and the tool-scope badge shows.", ["tool scope"]],
  ["The QA pages overflow in a narrow viewport.", ["QA", "overflow", "viewport"]],
  ["Our responsive support team answers within an hour.", []],
  ["The main bundle has a cancellation flag now, saved and pushed.", ["main bundle", "cancellation flag", "saved and pushed"]],
  ["The gift bundle is saved, and a push message tells people about it.", []],
  ["I'll go on from the latest main, so the concurrent change isn't lost.", ["latest main", "concurrent change"]],
  ["The limits are wired through the page and the run path.", ["wired through", "run path"]],
  ["The latest main menu has a path through the park for 40 concurrent players.", []],
  ["These high-level seats are for entry-level jobs, and chats are end-to-end encrypted.", []],
  ["The mock-up of branch 12 is ready, and the delivery route is on the map.", []],
  ["Your API key is saved, and both API keys work.", []],
] as const)
  test(`words nobody but programmers knows: ${JSON.stringify(text)}`, () => expect(jargon(text)).toEqual([...words]))

for (const [text, asks] of [
  ["Do you want me to publish it?", true],
  ["**Should I go on?**", true],
  ["Which one?\n\n1. Red\n2. Blue", true],
  ["What about payments? They work now.", false],
  ["Everything is done.", false],
  ["", false],
] as const)
  test(`waits for an answer: ${JSON.stringify(text)}`, () => expect(StepsPlugin.asks(text)).toBe(asks))
