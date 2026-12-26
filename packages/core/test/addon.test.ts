import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Addon } from "@hittab/core/addon"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { Global } from "@hittab/util/global"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "./lib/effect"

const commit = "a".repeat(40)
const skill = (name: string) => `---\nname: ${name}\ndescription: Does ${name}\n---\nBody of ${name}\n`

/** GitHub with one repository, `Acme/Tools`, holding `files`. A name ending in `@` is a symbolic link. */
const github = (
  files: Record<string, string>,
  use: (addon: Addon.Interface, config: string) => Effect.Effect<void, unknown>,
) =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir()))
    const client = HttpClient.make((request, url) => {
      const tree = {
        sha: commit,
        truncated: false,
        tree: Object.entries(files).map(([name, text]) => ({
          path: name.replace(/@$/, ""),
          mode: name.endsWith("@") ? "120000" : "100644",
          type: "blob",
          size: text.length,
        })),
      }
      const raw = `/Acme/Tools/${commit}/`
      const body =
        url.pathname === "/repos/Acme/Tools/commits/HEAD"
          ? JSON.stringify({ sha: commit })
          : url.pathname === `/repos/Acme/Tools/git/trees/${commit}`
            ? JSON.stringify(tree)
            : url.pathname.startsWith(raw)
              ? files[decodeURIComponent(url.pathname.slice(raw.length))]
              : undefined
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(body ?? "", { status: body === undefined ? 404 : 200 })),
      )
    })
    yield* Effect.gen(function* () {
      yield* use(yield* Addon.Service, tmp.path)
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(Addon.node, [
          Global.node.replace(Global.layerWith({ config: tmp.path })),
          httpClient.replace(Layer.succeed(HttpClient.HttpClient, client)),
        ]),
      ),
    )
  })

describe("Addon", () => {
  it.live("installs a plugin's skills and tools, and leaves its hooks out", () =>
    github(
      {
        ".codex-plugin/plugin.json": JSON.stringify({
          name: "tools",
          description: "Useful tools",
          license: "MIT",
          skills: "./skills/",
          hooks: "./hooks/hooks.json",
          interface: { displayName: "Acme Tools" },
        }),
        ".mcp.json": JSON.stringify({
          mcpServers: {
            web: { type: "http", url: "https://mcp.acme.test/mcp", headers: { Authorization: "Bearer ${ACME_KEY}" } },
            files: { command: "npx", args: ["-y", "acme-files"], env: { KEY: "${ACME_KEY:-none}" } },
            bundled: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.js"] },
          },
        }),
        "skills/draw/SKILL.md": skill("draw"),
        "skills/draw/scripts/draw.py": "print(1)",
        "skills/draw/secret@": "/etc/passwd",
        "other/SKILL.md": skill("other"),
        "hooks/hooks.json": "{}",
      },
      (addon, config) =>
        Effect.gen(function* () {
          const found = yield* addon.inspect("https://github.com/Acme/Tools/tree/main")
          expect(found).toMatchObject({
            id: "acme--tools",
            name: "Acme Tools",
            license: "MIT",
            commit,
            skills: [{ name: "draw", description: "Does draw" }],
            servers: [
              { name: "web", type: "remote", target: "https://mcp.acme.test/mcp" },
              { name: "files", type: "local", target: "npx -y acme-files" },
            ],
            unused: ["hooks", "bundled"],
          })
          expect(yield* addon.list()).toEqual([])

          const installed = yield* addon.install("Acme/Tools", found.commit)
          expect(installed.servers).toEqual({
            web: {
              type: "remote",
              url: "https://mcp.acme.test/mcp",
              headers: { Authorization: "Bearer {env:ACME_KEY}" },
            },
            files: { type: "local", command: ["npx", "-y", "acme-files"], environment: { KEY: "{env:ACME_KEY}" } },
          })
          const root = path.join(config, "skills")
          const written = yield* Effect.promise(() => fs.readdir(root, { recursive: true, withFileTypes: true }))
          expect(
            written
              .filter((x) => x.isFile())
              .map((x) => path.relative(root, path.join(x.parentPath, x.name)).replaceAll("\\", "/"))
              .toSorted(),
          ).toEqual(["acme--tools/addon.json", "acme--tools/draw/SKILL.md", "acme--tools/draw/scripts/draw.py"])
          expect(yield* addon.list()).toEqual([installed.info])

          expect(yield* addon.remove(installed.info.id)).toEqual(["web", "files"])
          expect(yield* addon.list()).toEqual([])
          expect(yield* Effect.promise(() => fs.readdir(root))).toEqual([])
        }),
    ),
  )

  it.live("takes a repository that is one skill", () =>
    github({ "SKILL.md": skill("tools"), "notes.md": "More" }, (addon) =>
      Effect.gen(function* () {
        expect((yield* addon.inspect("Acme/Tools")).skills).toEqual([{ name: "tools", description: "Does tools" }])
      }),
    ),
  )

  it.live("ignores a skills folder outside of the repository", () =>
    github({ "plugin.json": JSON.stringify({ skills: "../../secrets" }), "readme.md": "Hi" }, (addon) =>
      Effect.gen(function* () {
        expect(yield* addon.inspect("Acme/Tools").pipe(Effect.flip)).toBeInstanceOf(Addon.SourceError)
      }),
    ),
  )

  it.live("only takes GitHub links", () =>
    github({}, (addon) =>
      Effect.gen(function* () {
        for (const source of ["https://evil.test/Acme/Tools", "Acme", "Acme/..", "", "../Acme/Tools"])
          expect(yield* addon.inspect(source).pipe(Effect.flip)).toBeInstanceOf(Addon.SourceError)
      }),
    ),
  )
})
