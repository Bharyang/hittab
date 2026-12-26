import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { ProjectClone } from "@hittab/core/project/clone"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Global } from "@hittab/util/global"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "./lib/effect"

const at = (home: string) =>
  Effect.provide(
    LayerNode.compile(LayerNode.group([ProjectClone.node]), {
      replacements: [Global.node.replace(Layer.succeed(Global.Service, Global.Service.of(Global.make({ home }))))],
    }),
  )

/** Git programs start slowly on a busy Windows computer. */
const slow = 60_000

describe.concurrent("ProjectClone", () => {
  it.live(
    "copies a repository into a folder of its own each time",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const source = path.join(tmp.path, "source")
        yield* Effect.promise(async () => {
          await $`git init -q -b main ${source}`.quiet()
          await fs.writeFile(path.join(source, "hello.txt"), "hello")
          await $`git add . && git -c user.name=t -c user.email=t@example.com commit -qm first`.cwd(source).quiet()
          await $`git clone -q --bare ${source} ${path.join(tmp.path, "project.git")}`.quiet()
          await $`git update-server-info`.cwd(path.join(tmp.path, "project.git")).quiet()
        })
        const site = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              hostname: "127.0.0.1",
              port: 0,
              async fetch(request) {
                const file = Bun.file(path.join(tmp.path, decodeURIComponent(new URL(request.url).pathname)))
                return (await file.exists()) ? new Response(file) : new Response("no", { status: 404 })
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )
        const home = path.join(tmp.path, "home")
        yield* Effect.gen(function* () {
          const project = yield* ProjectClone.Service
          const first = yield* project.clone(`http://127.0.0.1:${site.port}/project.git`)
          expect(first).toBe(path.join(home, "HitTab", "project"))
          expect(yield* Effect.promise(() => fs.readFile(path.join(first, "hello.txt"), "utf8"))).toBe("hello")
          expect(yield* project.clone(`http://127.0.0.1:${site.port}/project.git`)).toBe(`${first}-2`)

          const missing = yield* Effect.flip(project.clone(`http://me:hunter22@127.0.0.1:${site.port}/nothing.git`))
          expect(missing.message).toContain("not found")
          expect(missing.message).not.toContain("hunter22")
        }).pipe(at(home))
      }),
    slow,
  )

  it.live(
    "refuses what isn't a repository on another computer",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        yield* Effect.gen(function* () {
          const project = yield* ProjectClone.Service
          for (const remote of ["", "hello", `file://${tmp.path}`, "--upload-pack=calc"])
            expect((yield* Effect.flip(project.clone(remote))).message).toContain("isn't a Git link")
          expect((yield* Effect.flip(project.clone("ext::sh -c calc"))).message).not.toBe("")
          expect(yield* Effect.promise(() => fs.readdir(path.join(tmp.path, "HitTab")).catch(() => []))).toEqual([])
        }).pipe(at(tmp.path))
      }),
    slow,
  )
})
