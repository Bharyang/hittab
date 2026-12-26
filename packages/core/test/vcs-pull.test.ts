import { $ } from "bun"
import { describe, expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Location } from "@hittab/core/location"
import { AbsolutePath } from "@hittab/core/schema"
import { githubRepository, VcsPull } from "@hittab/core/vcs/pull"
import { tmpdir } from "./fixture/tmpdir"
import { location } from "./fixture/location"
import { it } from "./lib/effect"

const SECRET = "test-secret"
const summary = {
  number: 7,
  title: "Fix the menu",
  url: "https://github.com/acme/tools/pull/7",
  isDraft: false,
  state: "OPEN",
  updatedAt: "2026-01-02T00:00:00Z",
  headRefName: "fix-menu",
  baseRefName: "main",
  reviewDecision: "CHANGES_REQUESTED",
  author: { login: "sam" },
}
const pull = {
  ...summary,
  body: "Closes the menu.",
  headRefOid: "abc123",
  changedFiles: 1,
  mergeable: "MERGEABLE",
  mergeStateStatus: "UNSTABLE",
  comments: { nodes: [{ author: null, body: "Nice", createdAt: "2026-01-03T00:00:00Z" }] },
  reviews: {
    nodes: [
      {
        author: { login: "kim" },
        body: "",
        state: "CHANGES_REQUESTED",
        submittedAt: "2026-01-02T00:00:00Z",
        comments: {
          nodes: [
            { author: { login: "kim" }, body: "Why?", createdAt: "2026-01-02T00:00:01Z", path: "src/menu.ts", line: 4 },
          ],
        },
      },
    ],
  },
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            state: "FAILURE",
            contexts: {
              nodes: [
                { context: "deploy", state: "SUCCESS", targetUrl: "javascript:alert(1)" },
                {
                  name: "test",
                  status: "COMPLETED",
                  conclusion: "FAILURE",
                  detailsUrl: "https://github.com/acme/tools/actions/runs/1/job/2",
                  databaseId: 2,
                  checkSuite: { app: { slug: "github-actions" } },
                },
              ],
            },
          },
        },
      },
    ],
  },
}

interface Sent {
  readonly method: string
  readonly url: string
  readonly secret: string | undefined
  readonly body: any
}

/** A project on `remote`, a GitHub that answers for it, and what it was sent. */
const github = (
  use: (pulls: VcsPull.Interface, sent: Sent[]) => Effect.Effect<void, unknown>,
  options: { remote?: string; signedIn?: boolean; mergeStatus?: number; permission?: string } = {},
) =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir()))
    yield* Effect.promise(async () => {
      await $`git init -q && git remote add origin ${options.remote ?? "git@github.com:acme/tools.git"}`.cwd(tmp.path)
      // Only this project's own helper: never the sign-ins of whoever runs the test.
      await $`git config --add credential.helper ""`.cwd(tmp.path)
      const answer = `!f() { test "$1" = get && echo username=sam && echo password=${SECRET}; }; f`
      if (options.signedIn !== false) await $`git config --add credential.helper ${answer}`.cwd(tmp.path)
    })
    const sent: Sent[] = []
    const client = HttpClient.make((request, url) => {
      const body =
        request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : undefined
      sent.push({ method: request.method, url: url.href, secret: request.headers.authorization, body })
      const answer = (status: number, value: unknown) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(typeof value === "string" ? value : JSON.stringify(value), { status }),
          ),
        )
      if (url.pathname === "/graphql")
        return answer(200, {
          data: body.variables.number
            ? {
                viewer: { login: "sam" },
                repository: {
                  viewerPermission: options.permission ?? "WRITE",
                  mergeCommitAllowed: true,
                  squashMergeAllowed: true,
                  rebaseMergeAllowed: false,
                  viewerDefaultMergeMethod: "MERGE",
                  pullRequest: pull,
                },
              }
            : { repository: { pullRequests: { nodes: [{ ...summary, commits: { nodes: [] } }] } } },
        })
      if (url.pathname.endsWith("/files"))
        return answer(200, [{ filename: "src/menu.ts", additions: 1, deletions: 0, patch: "@@ -1 +1,2 @@\n a\n+b" }])
      if (url.pathname.endsWith("/logs")) return answer(200, "2026-01-01T00:00:00.123Z \u001b[31mfailed\u001b[0m\n")
      if (url.pathname.endsWith("/merge"))
        return answer(options.mergeStatus ?? 200, { message: "Required status check is expected." })
      return answer(201, {})
    })
    yield* Effect.gen(function* () {
      yield* use(yield* VcsPull.Service, sent)
    }).pipe(
      Effect.provide(
        LayerNode.compile(LayerNode.group([VcsPull.node]), {
          replacements: [
            httpClient.replace(Layer.succeed(HttpClient.HttpClient, client)),
            Location.node.replace(
              Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(
                    { directory: AbsolutePath.make(tmp.path) },
                    { vcs: { type: "git", store: AbsolutePath.make(path.join(tmp.path, ".git")) } },
                  ),
                ),
              ),
            ),
          ],
        }),
      ),
    )
  })

/** Every call starts a few Git programs, which Windows does slowly on a busy computer. */
const slow = 60_000

describe.concurrent("VcsPull", () => {
  it.live(
    "lists and reads pull requests with Git's own sign-in",
    () =>
      github((pulls, sent) =>
        Effect.gen(function* () {
          expect(yield* pulls.list()).toMatchObject({
            access: "ready",
            repository: "acme/tools",
            items: [{ number: 7, state: "open", checks: "none", review: "changes", author: "sam", branch: "fix-menu" }],
          })
          const detail = yield* pulls.get(7)
          expect(detail).toMatchObject({
            head: "abc123",
            mine: true,
            ways: ["merge", "squash"],
            pull: { checks: "failed" },
          })
          expect(detail.blocked).toBeUndefined()
          expect(detail.checks).toEqual([
            { name: "test", state: "failed", url: "https://github.com/acme/tools/actions/runs/1/job/2", job: 2 },
            { name: "deploy", state: "passed" },
          ])
          expect(detail.comments.map((note) => [note.author, note.body, note.verdict, note.file])).toEqual([
            ["kim", "", "changes", undefined],
            ["kim", "Why?", undefined, "src/menu.ts"],
            ["ghost", "Nice", undefined, undefined],
          ])
          expect(detail.files).toEqual([
            { file: "src/menu.ts", additions: 1, deletions: 0, patch: "@@ -1 +1,2 @@\n a\n+b" },
          ])
          expect(yield* pulls.log(2)).toEqual({ text: "failed" })
          expect(
            sent.every((one) => one.secret === `Bearer ${SECRET}` && one.url.startsWith("https://api.github.com/")),
          ).toBe(true)
        }),
      ),
    slow,
  )

  it.live(
    "replies and merges only the commit that was looked at",
    () =>
      github((pulls, sent) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(pulls.reply(7, { kind: "changes", body: " " }))).message).toBe(
            "Write something first.",
          )
          yield* pulls.reply(7, { kind: "comment", body: "Thanks" })
          yield* pulls.reply(7, { kind: "approve" })
          yield* pulls.merge(7, { way: "squash", head: "abc123" })
          expect(sent.map((one) => [one.method, new URL(one.url).pathname, one.body])).toEqual([
            ["POST", "/repos/acme/tools/issues/7/comments", { body: "Thanks" }],
            ["POST", "/repos/acme/tools/pulls/7/reviews", { event: "APPROVE" }],
            ["PUT", "/repos/acme/tools/pulls/7/merge", { merge_method: "squash", sha: "abc123" }],
          ])
        }),
      ),
    slow,
  )

  it.live(
    "says why GitHub refused, without the sign-in",
    () =>
      Effect.gen(function* () {
        const refused = (mergeStatus: number, message: string) =>
          github(
            (pulls) =>
              Effect.gen(function* () {
                expect((yield* Effect.flip(pulls.merge(7, { way: "merge", head: "old" }))).message).toBe(message)
              }),
            { mergeStatus },
          )
        yield* refused(405, "GitHub said: Required status check is expected.")
        yield* refused(409, "Something was pushed since you opened this. Look at the changes again first.")
        yield* refused(401, "GitHub no longer accepts this computer's sign-in. Sign in again.")
      }),
    slow,
  )

  it.live(
    "leaves merging to people who may, and other hosts alone",
    () =>
      Effect.gen(function* () {
        yield* github(
          (pulls) =>
            Effect.gen(function* () {
              expect((yield* pulls.get(7)).blocked).toBe("access")
            }),
          { permission: "READ" },
        )
        yield* github(
          (pulls, sent) =>
            Effect.gen(function* () {
              expect(yield* pulls.list()).toEqual({ access: "unsupported", items: [] })
              expect(sent).toEqual([])
            }),
          { remote: "https://gitlab.com/acme/tools.git" },
        )
      }),
    slow,
  )

  it.effect("reads GitHub addresses", () =>
    Effect.sync(() => {
      const api = (remote: string) => githubRepository(remote)?.rest
      expect(api("https://github.com/acme/tools.git")).toBe("https://api.github.com")
      expect(api("git@github.com-work:acme/tools.git")).toBe("https://api.github.com")
      expect(api("https://github.example.com/acme/tools")).toBe("https://github.example.com/api/v3")
      expect(api("https://notgithub.com/acme/tools")).toBeUndefined()
    }),
  )
})
