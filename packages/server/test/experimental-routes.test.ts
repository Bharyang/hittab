import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"

it.live("explains a link that isn't a GitHub one, and removing an unknown add-on changes nothing", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("hittab-addon-endpoint-")))
    const server = yield* startServer(path.join(tmp.path, "global"))
    const call = (method: string, route: string, body?: unknown) =>
      Effect.promise(() =>
        fetch(new URL(`/api/experimental/addon${route}`, server.base), {
          method,
          headers: { ...server.headers, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )

    const inspected = yield* call("POST", "/inspect", { source: "https://evil.test/acme/tools" })
    expect(inspected.status).toBe(400)
    expect(yield* Effect.promise(() => inspected.json())).toMatchObject({ field: "source" })
    expect((yield* call("POST", "/install", { source: "acme/tools", commit: "main" })).status).toBe(400)
    expect((yield* call("DELETE", "/hittab-test--not-installed")).status).toBe(204)
    expect((yield* call("GET", "")).status).toBe(200)
  }),
)

it.live("keeps a permission mode for each folder outside version control", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("hittab-permission-mode-")))
    const server = yield* startServer(path.join(tmp.path, "global"))
    const call = (directory: string, mode?: string | null) =>
      Effect.promise(async () => {
        const url = new URL("/api/experimental/permission/mode", server.base)
        url.searchParams.set("location[directory]", path.join(tmp.path, directory))
        const response = await fetch(url, {
          method: mode === undefined ? "GET" : "PUT",
          headers: { ...server.headers, "content-type": "application/json" },
          body: mode === undefined ? undefined : JSON.stringify({ mode }),
        })
        return { status: response.status, body: await response.json() }
      })
    yield* Effect.promise(() => Promise.all(["one", "two"].map((name) => fs.mkdir(path.join(tmp.path, name)))))

    expect(yield* call("one")).toMatchObject({ status: 200, body: { data: { mode: null } } })
    expect(yield* call("one", "careful")).toMatchObject({ status: 200, body: { data: { mode: "careful" } } })
    expect(yield* call("one")).toMatchObject({ body: { data: { mode: "careful" } } })
    expect(yield* call("two")).toMatchObject({ body: { data: { mode: null } } })
    expect((yield* call("one", "anything")).status).toBe(400)
  }),
)

it.live("says whether undo works in a folder", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("hittab-snapshot-status-")))
    const server = yield* startServer(path.join(tmp.path, "global"))
    const folder = path.join(tmp.path, "project")
    yield* Effect.promise(() => fs.mkdir(folder))
    const status = (directory: string) =>
      Effect.promise(async () => {
        const url = new URL("/api/experimental/snapshot/status", server.base)
        url.searchParams.set("location[directory]", directory)
        return (await fetch(url, { headers: server.headers })).json()
      })
    expect(yield* status(folder)).toMatchObject({ data: { active: true, left: [] } })
    expect(yield* status(path.parse(tmp.path).root)).toMatchObject({ data: { active: false, reason: "broad", left: [] } })
  }),
)
