import fs from "fs/promises"
import path from "path"
import { expect } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { Agent } from "@hittab/core/agent"
import { Bus } from "@hittab/core/bus"
import { Config } from "@hittab/core/config"
import { Database } from "@hittab/core/database/database"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { FileAccess } from "@hittab/core/file-access"
import { FileWrite } from "@hittab/core/file-write"
import { Flag } from "@hittab/core/flag"
import { Formatter } from "@hittab/core/formatter"
import { Location } from "@hittab/core/location"
import { Permission } from "@hittab/core/permission"
import { Project } from "@hittab/core/project"
import { ProjectTable } from "@hittab/core/project/sql"
import { AbsolutePath } from "@hittab/core/schema"
import { Session } from "@hittab/core/session"
import { SessionTable } from "@hittab/core/session/sql"
import { Tool } from "@hittab/core/tool"
import { WriteTool } from "@hittab/core/tool/plugin/write"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { location } from "./fixture/location"
import { withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const writeToolNode = makeLocationNode({
  name: "test/permission-mode-write",
  layer: Layer.effectDiscard(registerToolPlugin(WriteTool.Plugin)),
  deps: [Tool.node, FileWrite.node, Config.node, Flag.node],
})
const sessionID = Session.ID.make("ses_mode_files")
const it = testEffect(Layer.succeed(Flag.Overrides, undefined))

it.live("a file changes only once the person agrees, and stays as it was when they don't", () =>
  withTempDir((tmp) =>
    Effect.gen(function* () {
      const file = path.join(tmp.path, "mine.txt")
      const read = Effect.promise(() => fs.readFile(file, "utf8"))
      yield* Effect.promise(() => fs.writeFile(file, "original"))
      const { db } = yield* Database.Service
      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: AbsolutePath.make(tmp.path), sandboxes: [] })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: Project.ID.global,
          slug: "mode",
          directory: tmp.path,
          title: "mode",
          version: "test",
          agent: toolIdentity.agent,
        })
        .run()
        .pipe(Effect.orDie)
      const agents = yield* Agent.Service
      yield* agents.transform((editor) =>
        editor.update(toolIdentity.agent, (agent) => {
          agent.permissions = [{ action: "*", resource: "*", effect: "allow" }]
        }),
      )
      const permission = yield* Permission.Service
      const tools = yield* Tool.Service
      const write = (content: string) =>
        executeTool(tools, {
          sessionID,
          ...toolIdentity,
          call: { type: "tool-call", id: `call-${content}`, name: "write", input: { path: "mine.txt", content } },
        }).pipe(Effect.exit, Effect.forkScoped)
      const waiting = Effect.gen(function* () {
        while (true) {
          const [request] = yield* permission.list()
          if (request) return request
          yield* Effect.sleep("5 millis")
        }
      })

      yield* permission.setMode("ask")
      const refused = yield* write("refused")
      const first = yield* waiting
      expect(yield* read).toBe("original")
      yield* permission.reply({ requestID: first.id, reply: "reject" })
      yield* Fiber.join(refused)
      expect(yield* read).toBe("original")

      const approved = yield* write("approved")
      const second = yield* waiting
      expect(yield* read).toBe("original")
      yield* permission.reply({ requestID: second.id, reply: "once" })
      yield* Fiber.join(approved)
      expect(yield* read).toBe("approved")

      yield* permission.setMode("careful")
      yield* Fiber.join(yield* write("careful"))
      expect(yield* read).toBe("careful")
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(
          LayerNode.group([
            Database.node,
            Bus.node,
            Agent.node,
            Permission.node,
            Tool.node,
            FileAccess.node,
            writeToolNode,
          ]),
          [
            Location.node.replace(
              Layer.succeed(
                Location.Service,
                Location.Service.of(location({ directory: AbsolutePath.make(tmp.path) })),
              ),
            ),
            Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
            Config.node.replace(Config.testLayer()),
          ],
        ),
      ),
    ),
  ),
)
