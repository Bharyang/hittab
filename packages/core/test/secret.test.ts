import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@hittab/core/database/database"
import { KV } from "@hittab/core/kv"
import { Secret } from "@hittab/core/secret"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Context } from "effect"
import { Message, TextPart } from "@hittab/ai/effect"
import { ChatCompletions } from "@hittab/ai/apis"
import { Model } from "@hittab/schema/model"
import { Provider } from "@hittab/schema/provider"
import { Agent } from "@hittab/schema/agent"
import { Session } from "@hittab/schema/session"
import { ai } from "@hittab/ai/effect"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Config } from "@hittab/core/config"
import { Environment } from "@hittab/core/environment/index"
import { Location } from "@hittab/core/location"
import { PersistentPty } from "@hittab/core/persistent-pty"
import { Project } from "@hittab/core/project"
import { SessionModelRequest } from "@hittab/core/session/model-request"
import { SessionModelTransport } from "@hittab/core/session/model-transport"
import { Shell } from "@hittab/core/shell"
import { Global } from "@hittab/util/global"
import { hostEnvironmentLayer } from "./fixture/environment"
import { tempGlobalLayer } from "./fixture/global"
import { tempLocationLayer } from "./fixture/location"
import { disabledPersistentPtyLayer } from "./fixture/persistent-pty"
import { PluginTestLayer } from "./plugin/fixture"
import { it } from "./lib/effect"
import { languageModel } from "../../ai/test/lib/model"

/** A password store in memory, so no test reads or writes the computer's own. */
const vault = (values: Map<string, string>, works = true) => {
  const answer = <A>(run: () => A) =>
    works ? Effect.sync(run) : Effect.fail(new Secret.SecretError({ message: "no store" }))
  return Secret.vaultNode.replace(
    Layer.succeed(
      Secret.Vault,
      Secret.Vault.of({
        get: (name) => answer(() => values.get(name)),
        set: (name, value) => answer(() => void values.set(name, value)),
        remove: (name) => answer(() => void values.delete(name)),
      }),
    ),
  )
}
const store = (values: Map<string, string>, works?: boolean) =>
  LayerNode.compile(LayerNode.group([Secret.node, KV.node, Database.node]), { replacements: [vault(values, works)] })

describe("Secret", () => {
  it.effect("gives a project's commands its secrets, and hides them everywhere in what the AI reads", () =>
    Effect.gen(function* () {
      const secrets = yield* Secret.Service
      yield* secrets.set("project:one", "API_KEY", "p@ss/word+1")
      yield* secrets.set("project:one", "LONGER", "p@ss/word+1-and-more")
      expect(yield* secrets.list("project:one")).toEqual({ names: ["API_KEY", "LONGER"], kept: "vault" })
      expect(yield* secrets.environment("project:one")).toEqual({
        API_KEY: "p@ss/word+1",
        LONGER: "p@ss/word+1-and-more",
      })
      expect(yield* secrets.environment("project:two")).toEqual({})

      const clean = { type: "text", text: "nothing here" }
      const bytes = new Uint8Array([1, 2])
      const value = {
        content: [clean, { type: "text", text: "a p@ss/word+1 b p@ss/word+1-and-more" }],
        address: `https://x.test/?key=${encodeURIComponent("p@ss/word+1")}`,
        encoded: Buffer.from("p@ss/word+1").toString("base64"),
        bytes,
      }
      const hidden = yield* secrets.hide(value)
      expect(hidden).toEqual({
        content: [clean, { type: "text", text: "a [secret API_KEY] b [secret LONGER]" }],
        address: "https://x.test/?key=[secret API_KEY]",
        encoded: expect.stringContaining("[secret API_KEY]"),
        bytes,
      })
      // Untouched parts stay the same objects, and nothing is copied when there is nothing to hide.
      expect(hidden.content[0]).toBe(clean)
      expect(yield* secrets.hide(clean)).toBe(clean)
      const thought = { type: "reasoning", text: "p@ss/word+1" }
      expect(yield* secrets.hide(thought)).toBe(thought)
    }).pipe(Effect.provide(store(new Map()))),
  )

  it.effect("keeps values out of the database, and finds them again after a restart", () =>
    Effect.gen(function* () {
      const values = new Map<string, string>()
      const saved = yield* Effect.gen(function* () {
        const secrets = yield* Secret.Service
        yield* secrets.set("project:one", "API_KEY", "the-value")
        return (yield* (yield* KV.Service).scan({ prefix: "" })).entries
      }).pipe(Effect.provide(store(values)))
      expect(JSON.stringify(saved)).toContain("API_KEY")
      expect(JSON.stringify(saved)).not.toContain("the-value")

      yield* Effect.gen(function* () {
        const kv = yield* KV.Service
        yield* Effect.forEach(saved, (entry) => kv.set(entry.key, entry.value))
        const secrets = yield* Secret.Service
        expect(yield* secrets.environment("project:one")).toEqual({ API_KEY: "the-value" })
        expect(yield* secrets.hide("the-value")).toBe("[secret API_KEY]")
        yield* secrets.remove("project:one", "API_KEY")
        expect(yield* secrets.environment("project:one")).toEqual({})
        expect(values.size).toBe(0)
      }).pipe(Effect.provide(store(values)))
    }),
  )

  it.effect("works until the server stops on a computer without a password store, and says so", () =>
    Effect.gen(function* () {
      const secrets = yield* Secret.Service
      yield* secrets.set("project:one", "API_KEY", "the-value")
      expect(yield* secrets.list("project:one")).toEqual({ names: ["API_KEY"], kept: "memory" })
      expect(yield* (yield* KV.Service).scan({ prefix: "secret:" })).toEqual({ entries: [] })
      yield* secrets.remove("project:one", "API_KEY")
      expect((yield* secrets.list("project:one")).names).toEqual([])
    }).pipe(Effect.provide(store(new Map(), false))),
  )

  it.effect("refuses names the computer needs and values that would hide ordinary words", () =>
    Effect.gen(function* () {
      const secrets = yield* Secret.Service
      for (const [name, value] of [
        ["PATH", "C:/somewhere"],
        ["NODE_OPTIONS", "--require x"],
        ["PIN", "1234"],
        ["LONG", "x".repeat(3_000)],
      ] as const)
        expect(yield* secrets.set("project:one", name, value).pipe(Effect.flip)).toBeInstanceOf(Secret.SecretError)
      expect((yield* secrets.list("project:one")).names).toEqual([])
    }).pipe(Effect.provide(store(new Map()))),
  )

  it.live("a command can use a secret, and what it prints comes back with the name instead", () =>
    Effect.gen(function* () {
      const secrets = yield* Secret.Service
      const shell = yield* Shell.Service
      yield* secrets.set(Secret.placeOf(yield* Location.Service), "API_KEY", "the-value")
      const info = yield* shell.create(
        {
          shell: process.execPath,
          command: "unused",
          timeout: 0,
        },
        (invocation) =>
          Effect.sync(() => {
            // Plugins and permission prompts look at the command before it runs, and must not see the value.
            expect(JSON.stringify(invocation.env)).not.toContain("the-value")
            invocation.shell = process.platform === "win32" ? "powershell" : "/bin/sh"
            invocation.command =
              process.platform === "win32" ? 'Write-Output "key=$env:API_KEY"' : 'echo "key=$API_KEY"'
          }),
      )
      expect((yield* shell.result(info)).capture?.output.trim()).toBe("key=[secret API_KEY]")
      expect((yield* shell.output(info.id)).output.trim()).toBe("key=[secret API_KEY]")
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(LayerNode.group([Shell.node, Secret.node, Location.node]), [
          Location.node.replace(tempLocationLayer),
          Global.node.replace(tempGlobalLayer),
          Config.node.replace(Config.testLayer()),
          Environment.node.replace(hostEnvironmentLayer),
          PersistentPty.node.replace(disabledPersistentPtyLayer),
          vault(new Map()),
        ]),
      ),
    ),
  )

  it.effect("nothing sent to an AI company carries a secret, even one typed into the chat", () =>
    Effect.gen(function* () {
      const secrets = yield* Secret.Service
      yield* secrets.set("project:one", "API_KEY", "the-value")
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer))
      const prepared = yield* requests.provider(
        {
          sessionID: Session.ID.make("ses_secret"),
          agent: Agent.ID.make("build"),
          model: { id: Model.ID.make("test"), providerID: Provider.ID.make("test") },
          kind: "generate",
        },
        Project.ID.global,
        ai.request({
          model: languageModel({
            id: "test",
            provider: "test",
            api: ChatCompletions.with({ baseURL: "https://x.test/v1" }),
          }),
          system: "Use the-value",
          messages: [Message.user([TextPart.make("my key is the-value")])],
        }),
      )
      expect(JSON.stringify([prepared.request.system, prepared.request.messages])).not.toContain("the-value")
      expect(JSON.stringify(prepared.request.messages)).toContain("my key is [secret API_KEY]")
      expect(prepared.request.messages[0]?.constructor.name).toBe(Message.user("x").constructor.name)
    }).pipe(
      Effect.provideService(
        SessionModelTransport.Service,
        SessionModelTransport.Service.of({
          context: () => Context.empty(),
          close: () => Effect.void,
          closeAll: Effect.void,
        }),
      ),
      Effect.provide(Layer.mergeAll(PluginTestLayer, store(new Map()))),
    ),
  )
})
