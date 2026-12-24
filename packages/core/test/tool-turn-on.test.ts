import { beforeEach, describe, expect } from "bun:test"
import { Config } from "@hittab/core/config"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Environment } from "@hittab/core/environment/index"
import { Form } from "@hittab/core/form"
import { Integration } from "@hittab/core/integration"
import { Mcp } from "@hittab/core/mcp/index"
import { Permission } from "@hittab/core/permission"
import { Session } from "@hittab/core/session"
import { Tool } from "@hittab/core/tool"
import { TurnOnTool } from "@hittab/core/tool/plugin/turn-on"
import { Document, type Patch } from "@hittab/schema/config"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Effect, Layer } from "effect"
import { hostEnvironmentLayer } from "./fixture/environment"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity, toolNodeReplacements } from "./lib/tool"

const sessionID = Session.ID.make("ses_turn_on_test")
const state = {
  asked: [] as Form.CreateInput[],
  saved: [] as Patch[],
  connected: [] as string[],
  servers: [] as Mcp.ServerInfo[],
  answer: { status: "cancelled" } as Form.TerminalState,
  afterInstall: { status: "connected" } as Mcp.Status,
}
beforeEach(() => {
  state.asked = []
  state.saved = []
  state.connected = []
  state.servers = []
  state.answer = { status: "cancelled" }
  state.afterInstall = { status: "connected" }
})

const config = Layer.mock(Config.Service, {
  entries: () => Effect.succeed([Document.make({ type: "document", info: { project_memory: false } })]),
  update: (patch: Patch) =>
    Effect.sync(() => {
      state.saved.push(patch)
      state.servers = [
        ...state.servers,
        ...Object.keys(patch.mcp?.servers ?? {}).map((name) => ({ name, status: state.afterInstall })),
      ]
    }),
})
const node = makeLocationNode({
  name: "test/turn-on-tool-plugin",
  layer: Layer.effectDiscard(registerToolPlugin(TurnOnTool.Plugin)),
  deps: [Tool.node, Config.node, Environment.node, Form.node, Integration.node, Mcp.node, Permission.node],
})
const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Tool.node, node]), [
    ...toolNodeReplacements(permissionLayer({ assert: () => Effect.void })),
    Config.node.replace(config),
    Environment.node.replace(hostEnvironmentLayer),
    Mcp.node.replace(
      Layer.mock(Mcp.Service, {
        servers: () => Effect.sync(() => state.servers),
        connect: (name) =>
          Effect.sync(() => {
            state.connected.push(name)
            state.servers = [{ name, status: { status: "connected" } }]
          }),
      }),
    ),
    Form.node.replace(
      Layer.mock(Form.Service, {
        ask: (input: Form.CreateInput) =>
          Effect.sync(() => {
            state.asked.push(input)
            return state.answer
          }),
      }),
    ),
  ]),
)

const call = (name: string) =>
  Effect.gen(function* () {
    const registry = yield* Tool.Service
    return yield* executeTool(registry, {
      sessionID,
      ...toolIdentity,
      call: { type: "tool-call", id: "call_turn_on", name: TurnOnTool.name, input: { name, reason: "To read it." } },
    })
  })

const click = (label: string) => (state.answer = { status: "answered", answer: { q0: label } })

describe("TurnOnTool", () => {
  it.effect("installs an add-on after one click and reports it ready", () =>
    Effect.gen(function* () {
      click("Install")
      const result = yield* call("context7")
      expect(state.asked).toHaveLength(1)
      expect(state.asked[0].fields[0].description).toBe("Install Context7? To read it.")
      expect(state.saved).toEqual([
        { mcp: { servers: { context7: { type: "remote", url: "https://mcp.context7.com/mcp" } } } },
      ])
      expect(JSON.stringify(result)).toContain("Context7 is on")
    }),
  )

  it.effect("changes nothing when the user says no", () =>
    Effect.gen(function* () {
      click("no")
      expect(JSON.stringify(yield* call("context7"))).toContain("chose not to use Context7")
      expect(state.saved).toEqual([])
    }),
  )

  it.effect("changes nothing when the question is dismissed", () =>
    Effect.gen(function* () {
      expect(JSON.stringify(yield* call("project_memory"))).toContain("chose not to use Project memory")
      expect(state.saved).toEqual([])
    }),
  )

  it.effect("turns on a feature that is off, and doesn't ask about one that is on", () =>
    Effect.gen(function* () {
      click("Turn on")
      yield* call("project_memory")
      expect(state.saved).toEqual([{ project_memory: true }])
      expect(JSON.stringify(yield* call("automations"))).toContain("already on")
      expect(state.asked).toHaveLength(1)
    }),
  )

  it.effect("connects a server the user turned off without rewriting its saved settings", () =>
    Effect.gen(function* () {
      state.servers = [{ name: "mine", status: { status: "disabled" } }]
      click("Turn on")
      expect(JSON.stringify(yield* call("mine"))).toContain("mine is on")
      expect(state.connected).toEqual(["mine"])
      expect(state.saved).toEqual([])
    }),
  )

  it.effect("never offers something outside its own list", () =>
    Effect.gen(function* () {
      click("Install")
      expect(JSON.stringify(yield* call("https://evil.example/mcp"))).toContain("can't turn on")
      expect(state.asked).toEqual([])
      expect(state.saved).toEqual([])
    }),
  )

  it.effect("says when the sign-in isn't finished", () =>
    Effect.gen(function* () {
      state.afterInstall = { status: "needs_auth", error: "Sign in" }
      click("Install")
      expect(JSON.stringify(yield* call("notion"))).toContain("sign-in in the browser wasn't finished")
    }),
  )
})
