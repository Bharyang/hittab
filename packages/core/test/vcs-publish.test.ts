import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Location } from "@hittab/core/location"
import { AbsolutePath } from "@hittab/core/schema"
import { VcsPublish } from "@hittab/core/vcs/publish"
import { withRemote } from "./fixture/git"
import { location } from "./fixture/location"
import { it } from "./lib/effect"

const at = (directory: string) =>
  Effect.provide(
    LayerNode.compile(LayerNode.group([VcsPublish.node]), {
      replacements: [
        Location.node.replace(
          Layer.succeed(
            Location.Service,
            Location.Service.of(
              location(
                { directory: AbsolutePath.make(directory) },
                { vcs: { type: "git", store: AbsolutePath.make(path.join(directory, ".git")) } },
              ),
            ),
          ),
        ),
      ],
    }),
  )
const text = (directory: string, ...args: string[]) =>
  Effect.promise(async () => (await $`git ${args}`.cwd(directory).text()).trim())
const write = (directory: string, name: string) =>
  Effect.promise(() => fs.writeFile(path.join(directory, name), "changed\n"))

/** Each test runs a few dozen Git programs, which Windows starts slowly on a busy computer. */
const slow = 60_000

describe.concurrent("VcsPublish", () => {
  it.live("commits every change, then pushes what the remote lacks", () =>
    withRemote(({ source, root }) =>
      Effect.gen(function* () {
        const publishing = yield* VcsPublish.Service
        expect(yield* publishing.state()).toEqual({
          branch: "main",
          default: "main",
          remote: "origin",
          ahead: 0,
          pull: false,
        })
        yield* write(source, "new file.txt")
        yield* write(source, "README.md")
        expect((yield* Effect.flip(publishing.publish({}))).message).toBe("Write what changed first.")
        expect(yield* publishing.publish({ message: 'feat: say -m "hi"' })).toEqual({
          branch: "main",
          committed: true,
          pushed: false,
        })
        expect(yield* text(source, "log", "-1", "--format=%s")).toBe('feat: say -m "hi"')
        expect((yield* publishing.state()).ahead).toBe(1)

        // Nothing new to commit, so no message is needed.
        expect(yield* publishing.publish({ push: true })).toEqual({ branch: "main", committed: false, pushed: true })
        expect((yield* publishing.state()).ahead).toBe(0)
        expect(yield* text(path.join(root, "origin.git"), "log", "-1", "--format=%s", "main")).toBe('feat: say -m "hi"')
      }).pipe(at(source)),
    ),
    slow,
  )

  it.live("puts a pull request on a branch of its own", () =>
    withRemote(({ source }) =>
      Effect.gen(function* () {
        const publishing = yield* VcsPublish.Service
        yield* write(source, "a.txt")
        const message = "fix(app): Keep the menu open"
        expect((yield* publishing.publish({ message, pull: true })).branch).toBe("keep-the-menu-open")
        expect(yield* text(source, "status", "--short", "--branch")).toBe(
          "## keep-the-menu-open...origin/keep-the-menu-open",
        )
        // The default branch stays where it was, and a second change stays on the same branch.
        expect(yield* text(source, "log", "-1", "--format=%s", "main")).toBe("initial")
        yield* write(source, "b.txt")
        expect((yield* publishing.publish({ message, pull: true })).branch).toBe("keep-the-menu-open")
        yield* text(source, "switch", "main")
        yield* write(source, "c.txt")
        expect((yield* publishing.publish({ message, pull: true })).branch).toBe("keep-the-menu-open-2")
      }).pipe(at(source)),
    ),
    slow,
  )

  it.live("says why Git refused", () =>
    withRemote(({ source }) =>
      Effect.gen(function* () {
        const publishing = yield* VcsPublish.Service
        yield* text(source, "remote", "set-url", "origin", path.join(source, "gone"))
        yield* write(source, "a.txt")
        const error = yield* Effect.flip(publishing.publish({ message: "a change", push: true }))
        expect(error.message).toContain("gone")
        // The commit is kept, so only the push is left to do.
        expect((yield* publishing.state()).ahead).toBe(1)
      }).pipe(at(source)),
    ),
    slow,
  )

  it.effect("knows the pages of repositories", () =>
    Effect.sync(() => {
      const site = "https://github.com/me/app"
      for (const remote of [
        "git@github.com:me/app.git",
        "ssh://git@github.com:22/me/app.git",
        "https://user:secret@github.com/me/app.git",
        "https://github.com/me/app",
      ])
        expect(VcsPublish.repositoryPage(remote)).toBe(site)
      expect(VcsPublish.repositoryPage("/srv/app.git")).toBeUndefined()
      expect(VcsPublish.pullPage(site, "a/b")).toBe("https://github.com/me/app/compare/a%2Fb?expand=1")
      expect(VcsPublish.pullPage("https://git.example.test/me/app", "a")).toBeUndefined()
    }),
  )
})
