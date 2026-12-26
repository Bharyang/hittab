export * as Addon from "./addon.js"

import path from "path"
import { Context, Effect, Layer, Option, Schedule, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Addon } from "@hittab/schema/addon"
import type { ConfigMCP } from "@hittab/schema/config/mcp"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { FSUtil } from "@hittab/util/fs-util"
import { Global } from "@hittab/util/global"
import { isRecord } from "@hittab/util/record"
import { ConfigMarkdown } from "./config/markdown.js"
import { SkillDiscovery } from "./skill/discovery.js"

export const Info = Addon.Info
export type Info = Addon.Info
export type ID = Addon.ID
type Server = typeof ConfigMCP.Server.Type

const RECORD = "addon.json"
/** Enough for the largest plugins seen (about 400 files in 5 MB), and a stop for a repository that isn't one. */
export const MAX_FILES = 1_500
export const MAX_BYTES = 25_000_000
const MANIFESTS = [".codex-plugin/plugin.json", ".claude-plugin/plugin.json", "plugin.json"]
const UNUSED = ["hooks", "agents", "commands"]

export class SourceError extends Schema.TaggedError<SourceError>()("Addon.SourceError", { message: Schema.String }) {}
export class DownloadError extends Schema.TaggedError<DownloadError>()("Addon.DownloadError", {
  message: Schema.String,
}) {}

const Tree = Schema.Struct({
  sha: Schema.String,
  truncated: Schema.Boolean,
  tree: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      mode: Schema.String,
      type: Schema.String,
      size: Schema.optional(Schema.Number),
    }),
  ),
})
const Commit = Schema.Struct({ sha: Addon.Commit })
const Record = Schema.fromJsonString(Schema.Struct({ info: Addon.Info, servers: Schema.Array(Schema.String) }))
const decodeRecord = Schema.decodeUnknownOption(Record)
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

export interface Installed {
  readonly info: Info
  /** The MCP servers to put in the configuration. */
  readonly servers: Readonly<Record<string, Server>>
}

export interface Interface {
  readonly list: () => Effect.Effect<Info[]>
  readonly inspect: (source: string, commit?: string) => Effect.Effect<Info, SourceError | DownloadError>
  /** Writes the skills. The caller adds `servers` to the configuration, which belongs to a Location. */
  readonly install: (source: string, commit: string) => Effect.Effect<Installed, SourceError | DownloadError>
  /** Deletes the skills and returns the names of the MCP servers that came with them. */
  readonly remove: (id: ID) => Effect.Effect<readonly string[]>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/Addon") {}

/** `owner/repo`, or the repository's GitHub address, with or without `.git` or a page inside it. */
export function parseSource(source: string) {
  const match = source
    .trim()
    .match(
      /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|github:)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?$/,
    )
  if (!match?.[1] || !match[2] || /^\.+$/.test(match[2])) return undefined
  return { owner: match[1], repo: match[2] }
}

interface Plan {
  readonly info: Info
  readonly servers: Record<string, Server>
  readonly files: readonly { readonly from: string; readonly to: string }[]
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.retryTransient({
        retryOn: "errors-and-responses",
        times: 2,
        schedule: Schedule.exponential(200).pipe(Schedule.jittered),
      }),
      HttpClient.filterStatusOk,
    )
    // The configuration's own skills folder: it is watched, so an add-on works without a restart.
    const root = path.join(global.config, "skills")

    const api = <S extends Schema.Top>(url: string, schema: S) =>
      HttpClientRequest.get(`https://api.github.com/repos/${url}`).pipe(
        HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
        http.execute,
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.mapError(
          () =>
            new DownloadError({
              message: "GitHub didn't answer for this repository. Check the link, or try again in a few minutes.",
            }),
        ),
      )

    const plan = Effect.fn("Addon.plan")(function* (source: string, pinned?: string) {
      const at = parseSource(source)
      if (!at) return yield* new SourceError({ message: "Enter a GitHub link, such as github.com/owner/project." })
      const repo = `${at.owner}/${at.repo}`
      const commit = pinned ?? (yield* api(`${repo}/commits/HEAD`, Commit)).sha
      const tree = yield* api(`${repo}/git/trees/${commit}?recursive=1`, Tree)
      // Symbolic links and submodules point outside of what was read.
      const files = new Map(
        tree.tree.filter((x) => x.type === "blob" && x.mode !== "120000").map((x) => [x.path, x.size ?? 0]),
      )
      const raw = (file: string) =>
        HttpClientRequest.get(
          `https://raw.githubusercontent.com/${repo}/${commit}/${file.split("/").map(encodeURIComponent).join("/")}`,
        ).pipe(
          http.execute,
          Effect.mapError(() => new DownloadError({ message: `Couldn't download ${file}. Try again.` })),
        )
      const read = (file: string) =>
        raw(file).pipe(
          Effect.flatMap((response) => response.text),
          Effect.mapError(() => new DownloadError({ message: `Couldn't download ${file}. Try again.` })),
        )
      const json = (file: string) =>
        files.has(file)
          ? read(file).pipe(Effect.map((text) => Option.getOrUndefined(decodeJson(text))))
          : Effect.succeed(undefined)

      const manifests = (yield* Effect.forEach(MANIFESTS, json, { concurrency: 3 })).filter(isRecord)
      const field = (key: string) => manifests.map((x) => x[key]).find((x) => x !== undefined)
      const words = (key: string) => {
        const value = field(key)
        return typeof value === "string" && value.trim() ? value.trim() : undefined
      }

      const folders = strings(field("skills") ?? "skills").flatMap((x) => {
        const folder = clean(x)
        return folder === undefined ? [] : [folder]
      })
      const manuals = [...files.keys()].filter((file) => path.posix.basename(file) === "SKILL.md")
      const inside = manuals.filter((file) => folders.some((x) => x === "" || file.startsWith(`${x}/`)))
      // A repository that is one skill keeps its SKILL.md at the top.
      const chosen = (inside.length ? inside : manuals.filter((file) => file === "SKILL.md")).filter(
        (file, _, all) => !all.some((x) => x !== file && file.startsWith(`${path.posix.dirname(x)}/`)),
      )
      const skills = chosen.map((manual) => {
        const directory = path.posix.dirname(manual)
        const top = directory === "."
        return {
          manual,
          name: (top ? at.repo : path.posix.basename(directory)).toLowerCase(),
          prefix: top ? "" : `${directory}/`,
        }
      })
      const wanted = skills.flatMap((skill) =>
        [...files.keys()]
          .filter((file) => file.startsWith(skill.prefix) && SkillDiscovery.isSafeRelativePath(file))
          .map((from) => ({ from, to: `${skill.name}/${from.slice(skill.prefix.length)}` })),
      )
      const bytes = wanted.reduce((sum, file) => sum + (files.get(file.from) ?? 0), 0)
      if (tree.truncated || wanted.length > MAX_FILES || bytes > MAX_BYTES)
        return yield* new SourceError({ message: "This project is too large to be an add-on." })

      const declared = field("mcpServers")
      const own = isRecord(declared) ? declared : yield* json(clean(String(declared ?? ".mcp.json")) ?? ".mcp.json")
      const listed = isRecord(own) && isRecord(own.mcpServers) ? own.mcpServers : isRecord(own) ? own : {}
      const converted = Object.entries(listed).map(([name, value]) => [name, server(value)] as const)
      const servers = Object.fromEntries(converted.flatMap(([name, value]) => (value ? [[name, value]] : [])))
      if (!skills.length && !Object.keys(servers).length)
        return yield* new SourceError({ message: "This project has no skills or tools HitTab can use." })

      const about = yield* Effect.forEach(
        skills,
        (skill) =>
          read(skill.manual).pipe(
            Effect.map((text) => {
              const description = ConfigMarkdown.parseOption(text)?.data.description
              return {
                name: skill.name,
                ...(typeof description === "string" ? { description: description.trim() } : {}),
              }
            }),
          ),
        { concurrency: 8 },
      )
      const shown = field("interface")
      const title = isRecord(shown) && typeof shown.displayName === "string" ? shown.displayName : words("name")
      const description = words("description")
      const license = words("license")
      return {
        info: Addon.Info.make({
          id: Addon.ID.make(`${at.owner}--${at.repo}`.toLowerCase()),
          name: title ?? at.repo,
          ...(description ? { description } : {}),
          url: `https://github.com/${repo}`,
          commit,
          ...(license ? { license } : {}),
          skills: about,
          servers: Object.entries(servers).map(([name, value]) => ({
            name,
            type: value.type,
            target: value.type === "remote" ? value.url : value.command.join(" "),
          })),
          unused: [
            ...UNUSED.filter(
              (x) => field(x) !== undefined || [...files.keys()].some((file) => file.startsWith(`${x}/`)),
            ),
            ...converted.flatMap(([name, value]) => (value ? [] : [name])),
          ],
        }),
        servers,
        files: wanted,
        raw,
      } satisfies Plan & { raw: typeof raw }
    })

    const record = (id: string) =>
      fs.readFileStringSafe(path.join(root, id, RECORD)).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.map((text) => Option.getOrUndefined(decodeRecord(text))),
      )

    return Service.of({
      list: Effect.fn("Addon.list")(function* () {
        const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []))
        const records = yield* Effect.forEach(
          entries.filter((entry) => entry.type === "Directory" && entry.name.includes("--")),
          (entry) => record(entry.name),
        )
        return records.flatMap((x) => (x ? [x.info] : [])).toSorted((a, b) => a.name.localeCompare(b.name))
      }),
      inspect: (source, commit) => plan(source, commit).pipe(Effect.map((x) => x.info)),
      install: Effect.fn("Addon.install")(function* (source, commit) {
        const found = yield* plan(source, commit)
        const target = path.join(root, found.info.id)
        // A name starting with a dot is outside of what the skill scan reads.
        const staging = path.join(root, `.${found.info.id}.${crypto.randomUUID()}`)
        yield* Effect.gen(function* () {
          yield* Effect.forEach(
            found.files,
            (file) =>
              Effect.gen(function* () {
                const destination = path.resolve(staging, file.to)
                if (!FSUtil.contains(staging, destination)) return
                const response = yield* found.raw(file.from)
                yield* fs.writeWithDirs(destination, new Uint8Array(yield* response.arrayBuffer))
              }),
            { concurrency: 16, discard: true },
          )
          yield* fs.writeWithDirs(
            path.join(staging, RECORD),
            `${JSON.stringify({ info: found.info, servers: Object.keys(found.servers) }, null, 2)}\n`,
          )
          yield* Effect.uninterruptible(
            fs.remove(target, { recursive: true, force: true }).pipe(Effect.andThen(fs.rename(staging, target))),
          )
        }).pipe(
          Effect.catchIf(
            (error) => !(error instanceof DownloadError),
            (cause) =>
              Effect.logError("failed to install add-on", { id: found.info.id, cause }).pipe(
                Effect.andThen(new DownloadError({ message: "Couldn't save the add-on on this computer. Try again." })),
              ),
          ),
          Effect.ensuring(fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)),
        )
        return { info: found.info, servers: found.servers }
      }),
      remove: Effect.fn("Addon.remove")(function* (id) {
        const found = yield* record(id)
        if (!found) return []
        yield* fs.remove(path.join(root, id), { recursive: true, force: true }).pipe(Effect.orDie)
        return found.servers
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [httpClient, FSUtil.node, Global.node] })

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value]
  return Array.isArray(value) ? value.filter((x) => typeof x === "string") : []
}

/** A manifest's `./skills/` as the repository lists it. `undefined` when it leaves the repository. */
function clean(value: string) {
  const normal = path.posix.normalize(value.replaceAll("\\", "/")).replace(/^\.?\/+|\/+$/g, "")
  if (normal === "." || normal === "") return ""
  return normal.split("/").includes("..") ? undefined : normal
}

/** An `.mcp.json` entry as a HitTab one. `undefined` for one that runs files of the plugin, which aren't kept. */
function server(value: unknown): Server | undefined {
  if (!isRecord(value) || JSON.stringify(value).includes("PLUGIN_ROOT")) return undefined
  const fill = (text: string) => text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g, "{env:$1}")
  const pairs = (x: unknown) => {
    const entries = isRecord(x)
      ? Object.entries(x).flatMap(([k, v]) => (typeof v === "string" ? [[k, fill(v)]] : []))
      : []
    return entries.length ? (Object.fromEntries(entries) as Record<string, string>) : undefined
  }
  if (typeof value.url === "string") {
    if (!/^https:\/\//.test(value.url)) return undefined
    const headers = pairs(value.headers)
    return { type: "remote", url: fill(value.url), ...(headers ? { headers } : {}) }
  }
  if (typeof value.command !== "string") return undefined
  const environment = pairs(value.env)
  return {
    type: "local",
    command: [value.command, ...strings(value.args)].map(fill),
    ...(environment ? { environment } : {}),
  }
}
