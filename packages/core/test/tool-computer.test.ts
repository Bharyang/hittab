import { beforeEach, describe, expect, test } from "bun:test"
import { ComputerKeys } from "@hittab/core/computer/keys"
import { ComputerPng } from "@hittab/core/computer/png"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Environment } from "@hittab/core/environment/index"
import { Form } from "@hittab/core/form"
import { Permission } from "@hittab/core/permission"
import { Session } from "@hittab/core/session"
import { Tool } from "@hittab/core/tool"
import { ComputerTool } from "@hittab/core/tool/plugin/computer"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Effect, Layer, type Schema } from "effect"
import { hostEnvironmentLayer } from "./fixture/environment"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity, toolNodeReplacements } from "./lib/tool"

const state = { asked: 0, yes: true, done: [] as unknown[], storage: new Map<string, Schema.Json>() }
beforeEach(() => {
  state.asked = 0
  state.yes = true
  state.done = []
  state.storage.clear()
})
const record =
  (name: string) =>
  (...input: unknown[]) =>
    void state.done.push([name, ...input])
const plugin = ComputerTool.make(() => ({
  screenshot: () => ({ png: ComputerPng.encode(new Uint8Array(16), 2, 2), width: 2, height: 2, window: "Notepad" }),
  move: record("move"),
  click: record("click"),
  drag: record("drag"),
  scroll: record("scroll"),
  type: record("type"),
  key: record("key"),
}))
const node = makeLocationNode({
  name: "test/computer-tool-plugin",
  layer: Layer.effectDiscard(
    registerToolPlugin(plugin, {
      storage: {
        get: (key) => Effect.sync(() => state.storage.get(key)),
        set: (key, value) => Effect.sync(() => void state.storage.set(key, value)),
        remove: () => Effect.die("unused"),
        scan: () => Effect.die("unused"),
      },
    }),
  ),
  deps: [Tool.node, Environment.node, Form.node, Permission.node],
})
const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Tool.node, node]), [
    ...toolNodeReplacements(permissionLayer({ assert: () => Effect.void })),
    Environment.node.replace(hostEnvironmentLayer),
    Form.node.replace(
      Layer.mock(Form.Service, {
        ask: () =>
          Effect.sync((): Form.TerminalState => {
            state.asked++
            return { status: "answered", answer: { q0: state.yes ? "yes" : "no" } }
          }),
      }),
    ),
  ]),
)

const call = (input: Record<string, unknown>, session = "ses_computer_test") =>
  Effect.gen(function* () {
    const registry = yield* Tool.Service
    return yield* executeTool(registry, {
      sessionID: Session.ID.make(session),
      ...toolIdentity,
      call: { type: "tool-call", id: "call_computer", name: ComputerTool.name, input: { seconds: 0, ...input } },
    })
  })

describe("ComputerTool", () => {
  it.effect("asks once per chat, then acts and returns the screen", () =>
    Effect.gen(function* () {
      const first = yield* call({ action: "screenshot" })
      yield* call({ action: "click", x: 1, y: 1, count: 2 })
      expect(state.asked).toBe(1)
      expect(state.done).toEqual([["click", { x: 1, y: 1 }, "left", 2]])
      expect(JSON.stringify(first)).toContain("data:image/png;base64,")
      yield* call({ action: "screenshot" }, "ses_another_chat")
      expect(state.asked).toBe(2)
    }),
  )

  it.effect("touches nothing when the user says no", () =>
    Effect.gen(function* () {
      state.yes = false
      expect(JSON.stringify(yield* call({ action: "type", text: "hello" }))).toContain("chose not to turn on")
      expect(state.done).toEqual([])
    }),
  )

  it.effect("tells the model which field an action misses", () =>
    Effect.gen(function* () {
      expect(JSON.stringify(yield* call({ action: "click", x: 1 }))).toContain('needs \\"y\\"')
    }),
  )
})

test("reads key names the ways models write them", () => {
  expect(ComputerKeys.parse("ctrl+shift+s")).toEqual([0x11, 0x10, 0x53])
  expect(ComputerKeys.parse("Page_Down")).toEqual([0x22])
  expect(ComputerKeys.parse("ArrowLeft")).toEqual([0x25])
  expect(ComputerKeys.parse("alt+F4")).toEqual([0x12, 0x73])
  expect(() => ComputerKeys.parse("nope")).toThrow('Unknown key "nope"')
})
