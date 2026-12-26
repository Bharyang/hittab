export * as SnapshotFolder from "./folder.js"

import { createHash, randomUUID } from "crypto"
import type { Stats } from "fs"
import fs, { type FileHandle } from "fs/promises"
import path from "path"
import { promisify } from "util"
import { gunzip, gzip } from "zlib"
import { formatPatch, structuredPatch } from "diff"
import type { FileDiff } from "@hittab/schema/file-diff"
import { ID } from "@hittab/schema/snapshot"
import { FSUtil } from "@hittab/util/fs-util"
import { RelativePath } from "../schema.js"
import { VcsPatch } from "../vcs/patch.js"

/**
 * Snapshots of a folder that isn't a repository, for undo. They need no Git on the computer: files are copied into a
 * store and each snapshot lists them (`trees/<id>.json`). One capture's new copies go into one file (`packs/<uuid>`,
 * each copy gzipped by itself), since thousands of small files take a virus scanner many seconds.
 *
 * What wasn't copied is written down as `skipped`, and is neither reported as changed nor touched by a restore: a
 * restore removes files a snapshot doesn't have, so "not copied" must never be read as "wasn't there".
 */
const PREFIX = "folder-"
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_TOTAL_BYTES = 200 * 1024 * 1024
const MAX_FILES = 20_000
const CONCURRENCY = 16
const KEEP = 30 * 24 * 60 * 60 * 1000
const DAY = 24 * 60 * 60 * 1000
/** A file written this shortly before it was read may change again without a new timestamp. */
const RACY = 2_000

/** Folders that tools fill and can fill again. */
const REBUILT = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".gradle",
  ".pytest_cache",
  ".mypy_cache",
  "$RECYCLE.BIN",
  "System Volume Information",
])

/** Where a copy is: its pack, and the bytes in it. */
type Place = readonly [pack: string, offset: number, length: number]
type Row = [file: string, hash: string, executable: boolean, ...place: Place]

interface Entry {
  readonly hash: string
  readonly place: Place
  readonly executable: boolean
}

interface Tree {
  readonly files: ReadonlyMap<string, Entry>
  /** Files and whole folders that were there and weren't copied. */
  readonly skipped: ReadonlySet<string>
  /** Folders with nothing in them, so that undo doesn't tidy away one that was already there. */
  readonly empty: ReadonlySet<string>
}

interface Seen {
  readonly stamp: string
  readonly hash: string
  readonly place: Place
}

export class TooManyFilesError extends Error {}

export const owns = (id: string) => id.startsWith(PREFIX)

export type Store = ReturnType<typeof make>

const stores = new Map<string, Store>()

/** One store per folder in a process, so that captures of it take turns and share what they have read. */
export function open(directory: string, root: string) {
  const key = JSON.stringify([directory, root])
  const store = stores.get(key) ?? make(directory, root)
  stores.set(key, store)
  return store
}

function make(directory: string, root: string) {
  const packs = path.join(directory, "packs")
  const trees = path.join(directory, "trees")
  let seen = new Map<string, Seen>()
  /** Copies already kept, by content. */
  const places = new Map<string, Place>()
  let large: readonly string[] = []
  let prepared = false
  let last: Promise<unknown> = Promise.resolve()

  const turn = <A>(run: () => Promise<A>) => {
    const next = last.then(run, run)
    last = next.catch(() => {})
    return next
  }

  const prepare = async () => {
    if (prepared) return
    await fs.mkdir(packs, { recursive: true, mode: 0o700 })
    await fs.mkdir(trees, { recursive: true, mode: 0o700 })
    await prune(packs, trees)
    const newest = (await listed(trees)).toSorted((a, b) => b.taken - a.taken)[0]
    if (newest) for (const entry of (await tree(newest.id)).files.values()) places.set(entry.hash, entry.place)
    prepared = true
  }

  /** Collects the copies of one capture. Nothing refers to them until `finish`. */
  const packing = () => {
    const name = randomUUID()
    const target = path.join(packs, name)
    const added = new Map<string, Place>()
    let end = 0
    let opened: Promise<FileHandle> | undefined
    return {
      keep: async (file: string, stat: Stats): Promise<Seen> => {
        const content = await fs.readFile(path.join(root, file))
        const hash = createHash("sha256").update(content).digest("hex")
        const stamp = Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs) > RACY ? stampOf(stat) : ""
        const known = places.get(hash) ?? added.get(hash)
        if (known) return { hash, stamp, place: known }
        const packed = await promisify(gzip)(content, { level: 1 })
        const place: Place = [name, end, packed.length]
        end += packed.length
        added.set(hash, place)
        const handle = await (opened ??= fs.open(target, "wx", 0o600))
        await handle.write(packed, 0, packed.length, place[1])
        return { hash, stamp, place }
      },
      finish: async () => {
        const handle = await opened
        await handle?.sync()
        await handle?.close()
        for (const [hash, place] of added) places.set(hash, place)
      },
      abandon: async () => {
        await opened?.then((handle) => handle.close()).catch(() => {})
        await fs.rm(target, { force: true })
      },
    }
  }

  const capture = () =>
    turn(async () => {
      await prepare()
      const found = await scan(root)
      const skipped = new Set(found.skipped)
      const total = found.files.reduce((sum, item) => sum + item.stat.size, 0)
      // The largest files are left out first, so that a folder of videos still has its text files covered.
      let over = total - MAX_TOTAL_BYTES
      const left = new Set<string>()
      if (over > 0)
        for (const item of found.files.toSorted((a, b) => b.stat.size - a.stat.size)) {
          if (over <= 0) break
          left.add(item.file)
          skipped.add(item.file)
          over -= item.stat.size
        }
      const pack = packing()
      const next = new Map<string, Seen>()
      const files = new Map<string, Entry>()
      try {
        await each(
          found.files.filter((item) => !left.has(item.file)),
          async (item) => {
            const known = seen.get(item.file)
            const kept =
              known && known.stamp === stampOf(item.stat)
                ? known
                : await pack.keep(item.file, item.stat).catch((error: NodeJS.ErrnoException) => {
                    // Only the file itself being unreadable leaves it out. The store failing (a full disk) must not.
                    if (error.path !== path.join(root, item.file) && error.syscall !== "read") throw error
                    return undefined
                  })
            if (!kept) return void skipped.add(item.file)
            next.set(item.file, kept)
            files.set(item.file, { hash: kept.hash, place: kept.place, executable: executable(item.stat) })
          },
        )
        await pack.finish()
      } catch (error) {
        await pack.abandon()
        throw error
      }
      seen = next
      large = [...found.large, ...left].sort()
      const rows = [...files].sort(byName)
      const rest = { skipped: [...skipped].sort(), empty: found.empty.toSorted() }
      // The id is what the folder holds, wherever the copies are.
      const content = JSON.stringify([rows.map(([file, entry]) => [file, entry.hash, entry.executable]), rest])
      const id = `${PREFIX}${createHash("sha256").update(content).digest("hex")}`
      const target = path.join(trees, `${id}.json`)
      // A new date on a list that is already there keeps it from being pruned.
      if (await exists(target)) await fs.utimes(target, new Date(), new Date())
      else
        await write(
          target,
          JSON.stringify({
            files: rows.map(([file, entry]): Row => [file, entry.hash, entry.executable, ...entry.place]),
            ...rest,
          }),
          0o600,
        )
      return ID.make(id)
    })

  const tree = async (id: string): Promise<Tree> => {
    if (!/^folder-[0-9a-f]{64}$/.test(id)) throw new Error(`Not a snapshot of a folder: ${id}`)
    const value: { files: Row[]; skipped: string[]; empty: string[] } = JSON.parse(
      await fs.readFile(path.join(trees, `${id}.json`), "utf8").catch(() => {
        throw new Error("The copy of these files is no longer kept")
      }),
    )
    return {
      files: new Map(value.files.map(([file, hash, executable, ...place]) => [file, { hash, executable, place }])),
      skipped: new Set(value.skipped),
      empty: new Set(value.empty),
    }
  }

  const read = async (entry: Entry) => {
    const [pack, offset, length] = entry.place
    const packed = Buffer.alloc(length)
    const handle = await fs.open(path.join(packs, pack), "r")
    try {
      await handle.read(packed, 0, length, offset)
    } finally {
      await handle.close()
    }
    const content = await promisify(gunzip)(packed)
    if (createHash("sha256").update(content).digest("hex") !== entry.hash) throw new Error("A stored copy is damaged")
    return content
  }

  const compare = async (from: string, to: string) => {
    const [before, after] = await Promise.all([tree(from), tree(to)])
    const changed = [...new Set([...before.files.keys(), ...after.files.keys()])]
      .filter((file) => {
        const a = before.files.get(file)
        const b = after.files.get(file)
        if (a?.hash === b?.hash && a?.executable === b?.executable) return false
        return !within(before.skipped, file) && !within(after.skipped, file)
      })
      .sort()
    return { before, after, changed }
  }

  const files = async (from: string, to: string) =>
    (await compare(from, to)).changed.map((file) => RelativePath.make(file))

  const diff = async (input: { from: string; to: string; context?: number; paths?: readonly string[] }) => {
    const compared = await compare(input.from, input.to)
    const wanted = input.paths ? new Set(input.paths) : undefined
    const result: FileDiff.Info[] = []
    let budget = VcsPatch.MAX_TOTAL_PATCH_BYTES
    for (const file of compared.changed) {
      if (wanted && !wanted.has(file)) continue
      const a = compared.before.files.get(file)
      const b = compared.after.files.get(file)
      const status = a ? (b ? "modified" : "deleted") : "added"
      const [before, after] = await Promise.all([a ? read(a) : Buffer.alloc(0), b ? read(b) : Buffer.alloc(0)])
      const patch =
        budget > 0 && !before.includes(0) && !after.includes(0)
          ? structuredPatch(file, file, before.toString("utf8"), after.toString("utf8"), "", "", {
              context: input.context ?? 3,
              timeout: 1_000,
            })
          : undefined
      const text = patch ? formatPatch(patch) : VcsPatch.emptyPatch(file)
      budget -= text.length
      result.push({
        file,
        status,
        patch: text,
        ...(patch ? VcsPatch.countPatch(text) : { additions: 0, deletions: 0 }),
      })
    }
    return result
  }

  const restore = (wanted: ReadonlyMap<string, string>) =>
    turn(async () => {
      const loaded = new Map<string, Tree>()
      for (const id of new Set(wanted.values())) loaded.set(id, await tree(id))
      const real = await fs.realpath(root)
      // Everything is read and checked before the first file is touched.
      const plan: { target: string; content?: Buffer; executable?: boolean; empty: ReadonlySet<string> }[] = []
      for (const [file, id] of wanted) {
        const target = path.resolve(root, file)
        if (target === root || !FSUtil.contains(root, target) || !FSUtil.contains(real, await realParent(target)))
          throw new Error(`Path escapes the folder: ${file}`)
        const from = loaded.get(id)!
        if (within(from.skipped, file)) continue
        const now = await fs.lstat(target).catch(() => undefined)
        // Too big to have been copied, so what it holds now could not be brought back.
        if (now?.isFile() && now.size > MAX_FILE_BYTES) continue
        const entry = from.files.get(file)
        if (entry) plan.push({ target, content: await read(entry), executable: entry.executable, empty: from.empty })
        else if (now && !now.isDirectory()) plan.push({ target, empty: from.empty })
      }
      // Removals first: a file may have to come back where a folder now is, or under another letter case.
      for (const item of plan) {
        if (item.content) continue
        await fs.rm(item.target, { force: true })
        await tidy(root, path.dirname(item.target), item.empty)
      }
      for (const item of plan) {
        if (!item.content) continue
        const mode = await fs.stat(item.target).then(
          (stat) => stat.mode & 0o777,
          () => 0o644,
        )
        await fs.mkdir(path.dirname(item.target), { recursive: true })
        await write(item.target, item.content, item.executable ? mode | 0o111 : mode & ~0o111)
      }
    })

  return { capture, large: () => large, files, diff, restore }
}

/** Every file of the folder. What can't be looked into is `skipped`, not missing. */
async function scan(root: string) {
  const files: { file: string; stat: Stats }[] = []
  const skipped: string[] = []
  const empty: string[] = []
  const large: string[] = []
  let folders = [""]
  while (folders.length) {
    const deeper: string[] = []
    await each(folders, async (folder) => {
      const entries = await fs.readdir(path.join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
        if (!folder) throw error
        return undefined
      })
      if (!entries) return void skipped.push(folder)
      if (folder && !entries.length) empty.push(folder)
      for (const entry of entries) {
        const file = folder ? `${folder}/${entry.name}` : entry.name
        if (REBUILT.has(entry.name)) {
          skipped.push(file)
          continue
        }
        if (entry.isDirectory()) {
          deeper.push(file)
          continue
        }
        const stat = entry.isFile() ? await fs.lstat(path.join(root, file)).catch(() => undefined) : undefined
        if (!stat?.isFile() || stat.size > MAX_FILE_BYTES) {
          skipped.push(file)
          if (stat?.isFile()) large.push(file)
          continue
        }
        files.push({ file, stat })
        if (files.length > MAX_FILES) throw new TooManyFilesError(`The folder has more than ${MAX_FILES} files`)
      }
    })
    folders = deeper
  }
  return { files, skipped, empty, large }
}

const listed = async (trees: string) =>
  Promise.all(
    (await fs.readdir(trees))
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => ({
        id: name.slice(0, -".json".length),
        file: path.join(trees, name),
        taken: (await fs.stat(path.join(trees, name))).mtimeMs,
      })),
  )

/** Forgets snapshots nobody took for a month, then the packs only they used. At most once a day. */
async function prune(packs: string, trees: string) {
  const marker = path.join(trees, ".pruned")
  const now = Date.now()
  const before = await fs.stat(marker).catch(() => undefined)
  if (before && now - before.mtimeMs < DAY) return
  const used = new Set<string>()
  for (const item of await listed(trees)) {
    if (now - item.taken > KEEP) {
      await fs.rm(item.file, { force: true })
      continue
    }
    const value: { files: Row[] } = JSON.parse(await fs.readFile(item.file, "utf8"))
    for (const row of value.files) used.add(row[3])
  }
  await each(await fs.readdir(packs), async (name) => {
    const file = path.join(packs, name)
    // Another process may be filling a pack whose list isn't there yet.
    if (!used.has(name) && now - (await fs.stat(file)).mtimeMs > DAY) await fs.rm(file, { force: true })
  })
  await fs.writeFile(marker, "")
}

/** Through a file beside it, so that a crash leaves the old content or the new and never half. */
async function write(target: string, content: string | Uint8Array, mode: number) {
  const temporary = path.join(path.dirname(target), `.hittab-${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temporary, content, { mode })
    await rename(temporary, target)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

/** Windows refuses for a moment while another program, such as a virus scanner, has the file open. */
async function rename(from: string, to: string, tries = 5): Promise<void> {
  const error = await fs.rename(from, to).then(
    () => undefined,
    (error: NodeJS.ErrnoException) => error,
  )
  if (!error) return
  if (tries <= 1 || !["EPERM", "EBUSY", "EACCES"].includes(error.code ?? "")) throw error
  await new Promise((resolve) => setTimeout(resolve, 40))
  return rename(from, to, tries - 1)
}

/** Removes the folders a removal left empty, up to one that was empty before. */
async function tidy(root: string, folder: string, empty: ReadonlySet<string>) {
  if (folder === root || !FSUtil.contains(root, folder)) return
  if (empty.has(path.relative(root, folder).replaceAll("\\", "/"))) return
  const removed = await fs.rmdir(folder).then(
    () => true,
    () => false,
  )
  if (removed) await tidy(root, path.dirname(folder), empty)
}

async function realParent(target: string): Promise<string> {
  const parent = path.dirname(target)
  if (parent === target) return parent
  return fs.realpath(parent).catch(() => realParent(parent))
}

async function each<A>(items: readonly A[], run: (item: A) => Promise<unknown>) {
  const queue = items.values()
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const item of queue) await run(item)
    }),
  )
}

function within(set: ReadonlySet<string>, file: string): boolean {
  if (set.has(file)) return true
  const at = file.lastIndexOf("/")
  return at > 0 && within(set, file.slice(0, at))
}

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  )

const executable = (stat: Stats) => process.platform !== "win32" && (stat.mode & 0o100) !== 0
const stampOf = (stat: Stats) => `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
const byName = (a: readonly [string, unknown], b: readonly [string, unknown]) =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
