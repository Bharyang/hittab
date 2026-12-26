import { expect } from "bun:test"
import { Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"

it.live("says why something that isn't a Git link can't be cloned", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const server = yield* startServer(tmp.path)
    const refused = yield* Effect.promise(() =>
      fetch(new URL("/api/experimental/project/clone", server.base), {
        method: "POST",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({ remote: "hello" }),
      }),
    )
    expect(refused.status).toBe(400)
    expect(yield* Effect.promise(() => refused.text())).toContain("isn't a Git link")
  }),
)
