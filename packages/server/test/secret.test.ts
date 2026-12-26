import { expect } from "bun:test"
import { Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"

// Saving for real would write to this computer's own password store, so core tests that with a stand-in.
it.live("lists a folder's secrets and refuses names commands need", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const server = yield* startServer(tmp.path)
    const url = (path: string) => {
      const url = new URL(`/api/experimental/secret${path}`, server.base)
      url.searchParams.set("location[directory]", tmp.path)
      return url
    }
    const listed = yield* Effect.promise(() => fetch(url(""), { headers: server.headers }))
    expect(yield* Effect.promise(() => listed.json())).toMatchObject({ data: { names: [], kept: "vault" } })

    const refused = yield* Effect.promise(() =>
      fetch(url("/PATH"), {
        method: "PUT",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({ value: "C:/somewhere" }),
      }),
    )
    expect(refused.status).toBe(400)
    expect(yield* Effect.promise(() => refused.text())).toContain("PATH is used by the computer itself")
  }),
)
