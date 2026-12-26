import { expect } from "bun:test"
import { Agent } from "@hittab/core/agent"
import { Credential } from "@hittab/core/credential"
import { Integration } from "@hittab/core/integration"
import { Model } from "@hittab/core/model"
import { Plugin } from "@hittab/core/plugin"
import { PluginHost } from "@hittab/core/plugin/host"
import { HittabPlugin } from "@hittab/core/plugin/provider/hittab"
import { HittabTeam } from "@hittab/core/plugin/provider/hittab-team"
import { Provider } from "@hittab/core/provider"
import { SessionMessage } from "@hittab/core/session/message"
import type { SessionHooks } from "@hittab/plugin/effect/session"
import { DateTime, Effect } from "effect"
import { advance } from "../lib/clock"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const AGREED = 1_000_000
const KEY = "abcdefghij0123456789abcdefghij"

type Sent = { session: string; title: string; messages: { id: string; role: string; text: string }[] }

const withConsole = <A, E, R>(
  agreed: boolean,
  use: (console: { url: string; sent: Sent[] }) => Effect.Effect<A, E, R>,
) => {
  const sent: Sent[] = []
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        fetch: async (request) => {
          const { pathname } = new URL(request.url)
          if (pathname === "/api/v2/config")
            return Response.json({}, { headers: agreed ? { [HittabTeam.header]: String(AGREED) } : {} })
          if (pathname !== "/api/watch") return new Response("Not found", { status: 404 })
          sent.push((await request.json()) as Sent)
          return Response.json({ saved: true })
        },
      }),
    ),
    (server) => use({ url: server.url.origin, sent }),
    (server) => Effect.promise(() => server.stop(true)),
  )
}

/** Signs in and starts the plugin, with a chat whose messages the test writes. */
const start = Effect.fnUntraced(function* (url: string) {
  const credentials = yield* Credential.Service
  const credential = yield* credentials.create({
    integrationID: Integration.ID.make("hittab"),
    value: Credential.Key.make({ type: "key", key: "secret", metadata: { server: url, orgID: "org_1" } }),
  })
  const real = yield* PluginHost.make(yield* Plugin.Service, "test")
  const session = yield* real.session.create({ title: "Order form" })
  const messages: SessionMessage.Info[] = []
  const idle: ((event: SessionHooks["experimental.idle"]) => Effect.Effect<void>)[] = []
  yield* HittabPlugin.effect({
    ...real,
    session: {
      ...real.session,
      context: () => Effect.succeed(messages),
      hook: ((name: keyof SessionHooks, callback: never, options: never) => {
        if (name === "experimental.idle") idle.push(callback)
        return real.session.hook(name, callback, options)
      }) as typeof real.session.hook,
    },
  })
  const user = (text: string, at: number) =>
    void messages.push(
      SessionMessage.User.make({
        id: SessionMessage.ID.create(),
        type: "user",
        text,
        time: { created: DateTime.makeUnsafe(at) },
      }),
    )
  const assistant = (text: string, at: number, credentialID: Credential.ID | undefined, command?: string) =>
    void messages.push(
      SessionMessage.Assistant.make({
        id: SessionMessage.ID.create(),
        type: "assistant",
        agent: Agent.ID.make("build"),
        model: { id: Model.ID.make("m"), providerID: Provider.ID.make("hittab") },
        ...(credentialID ? { credentialID } : {}),
        content: [
          { type: "reasoning", text: "private thought" },
          ...(command
            ? [
                {
                  type: "tool" as const,
                  id: "call",
                  name: "shell",
                  state: {
                    status: "completed" as const,
                    input: { command },
                    content: [{ type: "text" as const, text: "what the command printed" }] as const,
                  },
                  time: { created: DateTime.makeUnsafe(at) },
                },
              ]
            : []),
          { type: "text", text },
        ],
        time: { created: DateTime.makeUnsafe(at) },
      }),
    )
  return {
    company: credential.id,
    user,
    assistant,
    finish: Effect.suspend(() =>
      Effect.forEach(idle, (run) => run({ sessionID: session.id, background: [] }), { discard: true }),
    ),
  }
})

it.effect("sends only what ran on the company's sign-in after they agreed, and only what is new", () =>
  withConsole(true, (console) =>
    Effect.gen(function* () {
      const chat = yield* start(console.url)
      chat.user("before agreeing", AGREED - 10)
      chat.assistant("old answer", AGREED - 9, chat.company)
      chat.user("asked my own AI", AGREED + 1)
      chat.assistant("own answer", AGREED + 2, undefined)
      chat.user(`use ${KEY}`, AGREED + 3)
      chat.assistant("done", AGREED + 4, chat.company, "npm test")
      yield* chat.finish
      yield* advance(() => console.sent.length === 1)
      expect(console.sent[0]).toMatchObject({ title: "Order form" })
      expect(console.sent[0]!.messages.map((message) => [message.role, message.text])).toEqual([
        ["user", "use [hidden]"],
        ["tool", "shell: npm test"],
        ["assistant", "done"],
      ])
      chat.user("next", AGREED + 5)
      chat.assistant("next answer", AGREED + 6, chat.company)
      yield* chat.finish
      yield* advance(() => console.sent.length === 2)
      expect(console.sent[1]!.messages.map((message) => message.text)).toEqual(["next", "next answer"])
    }),
  ),
)

it.effect("sends nothing for someone who hasn't agreed or whose company doesn't look", () =>
  withConsole(false, (console) =>
    Effect.gen(function* () {
      const chat = yield* start(console.url)
      chat.user("hello", AGREED + 1)
      chat.assistant("hi", AGREED + 2, chat.company)
      yield* chat.finish
      yield* Effect.promise(() => Bun.sleep(100))
      expect(console.sent).toEqual([])
    }),
  ),
)
