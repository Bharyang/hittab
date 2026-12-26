import path from "node:path"
import type { LanguageModelV3, LanguageModelV3CallOptions, LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { define } from "@hittab/plugin/effect/plugin"
import { Session } from "@hittab/schema/session"
import { Effect, Option, Stream } from "effect"
import { Environment } from "../../../environment/index.js"
import { Model } from "../../../model.js"
import { Provider } from "../../../provider.js"
import { which } from "../../../util/which.js"
import type { PluginInternal } from "../../internal.js"
import type { AgentConnection } from "./connection.js"
import { KnownAgents } from "./known.js"
import { AgentSessions } from "./sessions.js"

export const ID = Provider.ID.acpAgent
const PACKAGE = "@hittab/acp-agent"
const KIND = "x-hittab-acp-kind"
const AGENT = "x-hittab-acp-agent"
const SESSION = "x-hittab-session-id"

/** How to start an agent here. Undefined when it isn't installed. */
export type Find = (agent: KnownAgents.Agent) => Omit<AgentConnection.Command, "cwd"> | undefined

const installed: Find = (agent) => {
  const program = which(agent.program)
  if (!program) return undefined
  if (!agent.bridge) return { file: program, args: agent.args, env: agent.env }
  const runner = which("npx")
  return runner ? { file: runner, args: ["-y", agent.bridge, ...agent.args], env: agent.env } : undefined
}

/**
 * Coding agents of other companies that are installed on this computer, each as a model to pick. The agent does the
 * work with its own tools and its own sign-in; HitTab shows it, and decides on what it asks leave for.
 */
export const make = (find: Find = installed, agents = KnownAgents.all) =>
  define({
    id: "hittab.provider.acp-agent",
    effect: Effect.fn("AcpAgent.Plugin")(function* (ctx) {
      const environment = yield* Effect.serviceOption(Environment.Service)
      if (Option.isSome(environment) && !environment.value.local) return
      const found = agents.filter((agent) => find(agent) !== undefined)
      if (found.length === 0) return

      const run = Effect.runPromiseWith(yield* Effect.context<never>())
      // Stopping the chat takes the question back.
      const ask = (signal: AbortSignal) => (input: Parameters<typeof ctx.permission.assert>[0]) =>
        run(
          ctx.permission.assert(input).pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          ),
          { signal },
        ).catch(() => false)
      const directory = ctx.location.directory
      const started = (sessionID: string, agent: string) => `started:${sessionID}:${agent}`
      const sessions = AgentSessions.make({
        command: find,
        directory,
        allow: async ({ sessionID, kind, title, paths, command }, signal) => {
          const allow = ask(signal)
          const id = Session.ID.make(sessionID)
          const outside = paths.filter((file) => {
            const from = path.relative(directory, path.resolve(directory, file))
            return from.startsWith("..") || path.isAbsolute(from)
          })
          if (
            outside.length > 0 &&
            !(await allow({ sessionID: id, action: "external_directory", resources: outside, metadata: { title } }))
          )
            return false
          if (kind === "execute")
            return allow({
              sessionID: id,
              action: "shell",
              resources: [command ?? title],
              metadata: { command: command ?? title },
            })
          const files = paths.map((file) =>
            path.relative(directory, path.resolve(directory, file)).replaceAll("\\", "/"),
          )
          if (["edit", "delete", "move"].includes(kind) && files.length > 0)
            return allow({ sessionID: id, action: "edit", resources: files, metadata: { title } })
          if (kind === "read" && files.length > 0)
            return allow({ sessionID: id, action: "read", resources: files, metadata: { title } })
          return allow({ sessionID: id, action: "external_agent", resources: [title], metadata: { title } })
        },
        start: async (sessionID, agent, signal) => {
          const allow = ask(signal)
          const key = started(sessionID, agent.id)
          if (await run(ctx.storage.get(key))) return true
          const title = agent.bridge
            ? `Start ${agent.name} in this folder. It works with its own tools, and its connector (${agent.bridge}) is downloaded from npm.`
            : `Start ${agent.name} in this folder. It works with its own tools.`
          if (
            !(await allow({
              sessionID: Session.ID.make(sessionID),
              action: "external_agent",
              resources: [agent.name],
              metadata: { title },
            }))
          )
            return false
          await run(ctx.storage.set(key, true))
          return true
        },
      })
      yield* Effect.addFinalizer(() => Effect.sync(sessions.close))
      yield* ctx.event.subscribe({ types: ["session.deleted"] }).pipe(
        Stream.runForEach((event) =>
          Effect.andThen(
            Effect.sync(() => sessions.stop(event.data.sessionID)),
            Effect.forEach(found, (agent) => ctx.storage.remove(started(event.data.sessionID, agent.id)), {
              discard: true,
            }),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* ctx.provider.transform((editor) =>
        editor.add({
          info: { id: ID, name: "Other agents", activation: "enabled", package: Provider.aisdk(PACKAGE) },
          models: found.map((agent) => ({
            ...Model.Info.default(ID, Model.ID.make(agent.id)),
            name: agent.name,
            // It shortens its own memory, so HitTab never has to.
            limit: { context: 10_000_000, output: 0 },
            capabilities: { tools: true, input: ["text"], output: ["text"] },
            cost: [],
          })),
        }),
      )
      yield* ctx.session.hook(
        "model.request",
        (event) =>
          Effect.sync(() => {
            event.headers[KIND] = event.kind
            event.headers[AGENT] = event.agent
          }),
        { providerID: ID },
      )
      // It already tried again by itself, and a second time could do its work twice.
      yield* ctx.session.hook("retry", (event) => Effect.sync(() => void (event.decision = { retry: false })), {
        providerID: ID,
      })
      yield* ctx.aisdk.hook(
        "sdk",
        (event) =>
          Effect.sync(() => {
            if (event.package !== PACKAGE) return
            event.sdk = {
              languageModel: (id: string) => {
                const agent = found.find((item) => item.id === id)
                if (!agent) throw new Error("That agent isn't installed on this computer.")
                return languageModel(agent, sessions)
              },
            }
          }),
        { providerID: ID },
      )
    }),
  } satisfies PluginInternal.InternalPlugin)

export const AcpAgentPlugin = make()

function languageModel(agent: KnownAgents.Agent, sessions: ReturnType<typeof AgentSessions.make>): LanguageModelV3 {
  return {
    specificationVersion: "v3",
    provider: ID,
    modelId: agent.id,
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error(`${agent.name} only answers in a chat.`)),
    async doStream(options) {
      const kind = options.headers?.[KIND]
      const stop = new AbortController()
      const signal = options.abortSignal ? AbortSignal.any([stop.signal, options.abortSignal]) : stop.signal
      let ended = false
      const stream = new ReadableStream<LanguageModelV3StreamPart>({
        start(controller) {
          const emit = (part: LanguageModelV3StreamPart) => {
            if (!ended) controller.enqueue(part)
          }
          const finish = (error?: unknown) => {
            if (ended) return
            ended = true
            if (error === undefined) return controller.close()
            controller.error(error)
          }
          emit({ type: "stream-start", warnings: [] })
          // A name for the chat isn't worth starting an agent for.
          if (kind === "title") {
            title(options).forEach(emit)
            return finish()
          }
          const sessionID = options.headers?.[SESSION]
          if (kind !== "primary" || !sessionID)
            return finish(new Error(`${agent.name} only answers in a chat. Pick another model for this.`))
          sessions
            .run(agent, {
              sessionID,
              planning: options.headers?.[AGENT] === "plan",
              prompt: options.prompt,
              signal,
              emit,
            })
            .then(() => finish(), finish)
        },
        cancel() {
          ended = true
          stop.abort()
        },
      })
      return { stream }
    },
  }
}

function title(options: LanguageModelV3CallOptions): LanguageModelV3StreamPart[] {
  const asked = options.prompt.findLast((item) => item.role === "user")
  const words =
    asked?.role === "user" ? asked.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ") : ""
  const line = words.replace(/\s+/g, " ").trim()
  const none = { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }
  return [
    { type: "text-start", id: "title" },
    {
      type: "text-delta",
      id: "title",
      delta: (line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line) || "New chat",
    },
    { type: "text-end", id: "title" },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: none, outputTokens: { total: 0, text: 0, reasoning: 0 } },
    },
  ]
}
