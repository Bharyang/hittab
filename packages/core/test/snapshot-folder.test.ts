import fs from "fs/promises"
import path from "path"
import { expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Git } from "@hittab/core/git"
import { Location } from "@hittab/core/location"
import { AbsolutePath, RelativePath } from "@hittab/core/schema"
import { Snapshot } from "@hittab/core/snapshot"
import { SnapshotFolder } from "@hittab/core/snapshot/folder"
import { Global } from "@hittab/util/global"
import { location } from "./fixture/location"
import { tmpdir, withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const big = Buffer.alloc(10 * 1024 * 1024 + 1, 7)

async function setup() {
  const tmp = await tmpdir()
  const root = path.join(await fs.realpath(tmp.path), "project")
  await fs.mkdir(root)
  const at = (file: string) => path.join(root, file)
  return {
    root,
    store: path.join(tmp.path, "store"),
    folder: SnapshotFolder.open(path.join(tmp.path, "store"), root),
    write: async (file: string, content: string | Uint8Array) => {
      await fs.mkdir(path.dirname(at(file)), { recursive: true })
      await fs.writeFile(at(file), content)
    },
    read: (file: string) => fs.readFile(at(file), "utf8").catch(() => undefined),
    remove: (file: string) => fs.rm(at(file), { recursive: true }),
    [Symbol.asyncDispose]: () => tmp[Symbol.asyncDispose](),
  }
}

const undo = async (folder: SnapshotFolder.Store, from: string, to: string) =>
  folder.restore(new Map((await folder.files(from, to)).map((file) => [file, from])))

test("brings back changed and deleted files, removes new ones, and can redo", async () => {
  await using t = await setup()
  const bytes = Buffer.from([0, 255, 1, 254, 13, 10])
  await t.write("a.txt", "one\r\ntwo\n")
  await t.write("deep/er/b.bin", bytes)
  await t.write("ünï cödé.txt", "keep")
  await fs.mkdir(path.join(t.root, "hollow"))
  const before = await t.folder.capture()
  await t.write("a.txt", "wrong")
  await t.remove("deep")
  await t.write("new/dir/c.txt", "new")
  await t.write("hollow/d.txt", "new")
  const after = await t.folder.capture()
  expect(await t.folder.files(before, after)).toEqual(
    ["a.txt", "deep/er/b.bin", "hollow/d.txt", "new/dir/c.txt"].map((file) => RelativePath.make(file)),
  )
  await undo(t.folder, before, after)
  expect(await t.read("a.txt")).toBe("one\r\ntwo\n")
  expect(await fs.readFile(path.join(t.root, "deep/er/b.bin"))).toEqual(bytes)
  expect((await fs.readdir(t.root)).sort()).toEqual(["a.txt", "deep", "hollow", "ünï cödé.txt"].sort())
  expect(await t.folder.capture()).toBe(before)
  await undo(t.folder, after, before)
  expect(await t.folder.capture()).toBe(after)
})

test("never touches files it has no copy of", async () => {
  await using t = await setup()
  await t.write("film.mp4", big)
  await t.write("node_modules/x/index.js", "x")
  await t.write("grows.txt", "small")
  const before = await t.folder.capture()
  await t.write("film.mp4", "shrunk")
  await t.write("node_modules/x/index.js", "y")
  await t.write("made.txt", "small")
  expect(t.folder.large()).toEqual(["film.mp4"])
  const after = await t.folder.capture()
  expect(await t.folder.files(before, after)).toEqual([RelativePath.make("made.txt")])
  await t.write("made.txt", big)
  await t.folder.restore(new Map(["film.mp4", "node_modules/x/index.js", "made.txt"].map((file) => [file, before])))
  expect(await t.read("film.mp4")).toBe("shrunk")
  expect(await t.read("node_modules/x/index.js")).toBe("y")
  expect((await fs.stat(path.join(t.root, "made.txt"))).size).toBe(big.length)
})

test("copies many files with the same content at once", async () => {
  await using t = await setup()
  for (const name of Array.from({ length: 60 }, (_, index) => `same/${index}.txt`)) await t.write(name, "same")
  const before = await t.folder.capture()
  await t.remove("same")
  await undo(t.folder, before, await t.folder.capture())
  expect(await t.folder.capture()).toBe(before)
  expect(await fs.readdir(path.join(t.root, "same"))).toHaveLength(60)
})

test("forgets month-old copies and keeps the ones still in use", async () => {
  await using t = await setup()
  await t.write("a.txt", "kept")
  await t.write("b.txt", "first")
  const old = await t.folder.capture()
  await t.write("b.txt", "second")
  const recent = await t.folder.capture()
  await t.write("b.txt", "third")
  const packs = path.join(t.store, "packs")
  const trees = path.join(t.store, "trees")
  const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  for (const name of await fs.readdir(packs)) await fs.utimes(path.join(packs, name), ago(40), ago(40))
  await fs.utimes(path.join(trees, `${old}.json`), ago(40), ago(40))
  await fs.utimes(path.join(trees, ".pruned"), ago(2), ago(2))
  // Another spelling of the store's path, as after a restart: nothing is remembered.
  const again = SnapshotFolder.open(t.store + path.sep, t.root)
  await again.capture()
  await expect(again.restore(new Map([["b.txt", old]]))).rejects.toThrow("no longer kept")
  await again.restore(new Map(["a.txt", "b.txt"].map((file) => [file, recent])))
  expect([await t.read("a.txt"), await t.read("b.txt")]).toEqual(["kept", "second"])
})

test("leaves files the undo doesn't name alone", async () => {
  await using t = await setup()
  await t.write("ai.txt", "old")
  await t.write("mine.txt", "old")
  const before = await t.folder.capture()
  await t.write("ai.txt", "new")
  const after = await t.folder.capture()
  await t.write("mine.txt", "my own edit")
  await undo(t.folder, before, after)
  expect([await t.read("ai.txt"), await t.read("mine.txt")]).toEqual(["old", "my own edit"])
})

test("sees a change that keeps a file's size, made right after a copy", async () => {
  await using t = await setup()
  await t.write("a.txt", "aaa")
  const before = await t.folder.capture()
  await t.write("a.txt", "bbb")
  expect(await t.folder.files(before, await t.folder.capture())).toEqual([RelativePath.make("a.txt")])
})

test("puts a file back where a folder now is, and a folder where a file now is", async () => {
  await using t = await setup()
  await t.write("a", "file")
  await t.write("b/c", "inside")
  const before = await t.folder.capture()
  await t.remove("a")
  await t.write("a/x", "x")
  await t.remove("b")
  await t.write("b", "file")
  await undo(t.folder, before, await t.folder.capture())
  expect([await t.read("a"), await t.read("b/c")]).toEqual(["file", "inside"])
})

test("changes nothing when a copy is damaged or the path leads out of the folder", async () => {
  await using t = await setup()
  await t.write("a.txt", "old a")
  await t.write("b.txt", "old b")
  const before = await t.folder.capture()
  await t.write("a.txt", "new a")
  await t.write("b.txt", "new b")
  const after = await t.folder.capture()
  await expect(t.folder.restore(new Map([["../out.txt", before]]))).rejects.toThrow("escapes")
  const outside = path.join(t.root, "..", "outside")
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, "x.txt"), "theirs")
  await fs.symlink(outside, path.join(t.root, "link"), "junction")
  await expect(t.folder.restore(new Map([["link/x.txt", before]]))).rejects.toThrow("escapes")
  expect(await fs.readFile(path.join(outside, "x.txt"), "utf8")).toBe("theirs")
  const packs = path.join(t.store, "packs")
  for (const name of await fs.readdir(packs)) await fs.writeFile(path.join(packs, name), "junk")
  await expect(undo(t.folder, before, after)).rejects.toThrow()
  expect([await t.read("a.txt"), await t.read("b.txt")]).toEqual(["new a", "new b"])
})

test("shows what changed line by line", async () => {
  await using t = await setup()
  await t.write("a.txt", "one\ntwo\n")
  await t.write("gone.txt", "x\n")
  const before = await t.folder.capture()
  await t.write("a.txt", "one\nthree\n")
  await t.remove("gone.txt")
  await t.write("pic.png", Buffer.from([0, 1]))
  const diffs = await t.folder.diff({ from: before, to: await t.folder.capture() })
  expect(diffs.map((x) => [x.file, x.status, x.additions, x.deletions])).toEqual([
    ["a.txt", "modified", 1, 1],
    ["gone.txt", "deleted", 0, 1],
    ["pic.png", "added", 0, 0],
  ])
  expect(diffs[0]!.patch).toContain("-two\n+three")
})

testEffect(Layer.empty).live("undo works in a folder without Git, on a computer without Git", () =>
  withTempDir((tmp) =>
    Effect.gen(function* () {
      const root = path.join(tmp.path, "project")
      const file = path.join(root, "a.txt")
      yield* Effect.promise(() => fs.mkdir(root))
      yield* Effect.promise(() => fs.writeFile(file, "good"))
      yield* Effect.gen(function* () {
        const snapshot = yield* Snapshot.Service
        yield* Effect.promise(() => fs.writeFile(path.join(root, "film.mp4"), big))
        expect(yield* snapshot.status()).toEqual({ active: true, left: ["film.mp4"] })
        const before = yield* snapshot.capture()
        yield* Effect.promise(() => fs.writeFile(file, "bad"))
        const after = yield* snapshot.capture()
        if (!before || !after) throw new Error("no snapshot")
        const files = yield* snapshot.files({ from: before, to: after })
        yield* snapshot.restore({ files: new Map(files.map((name) => [name, before])) })
        expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("good")
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(Snapshot.node, [
            Location.node.replace(
              Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(root) }))),
            ),
            Global.node.replace(Global.layerWith({ data: path.join(tmp.path, "data"), config: tmp.path })),
            // Any use of Git fails the test.
            Git.node.replace(Layer.succeed(Git.Service, {} as Git.Interface)),
          ]),
        ),
      )
    }),
  ),
)
