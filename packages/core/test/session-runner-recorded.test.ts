import { AI, Provider, Secret } from "@hittab/ai/effect"
import { HttpRecorder } from "@hittab/http-recorder"
import { ChatCompletions } from "@hittab/ai/apis"
import { Model } from "@hittab/core/model"
import { Database } from "@hittab/core/database/database"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { LayerNodePlatform } from "@hittab/core/effect/app-node-platform"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Bus } from "@hittab/core/bus"
import { EventTable } from "@hittab/core/event/sql"
import { Permission } from "@hittab/core/permission"
import { Agent } from "@hittab/core/agent"
import { Config } from "@hittab/core/config"
import { Project } from "@hittab/core/project"
import { ProjectTable } from "@hittab/core/project/sql"
import { AbsolutePath } from "@hittab/core/schema"
import { Session } from "@hittab/core/session"
import { Snapshot } from "@hittab/core/snapshot"
import { SessionProjector } from "@hittab/core/session/projector"
import { SessionExecution } from "@hittab/core/session/execution"
import { SessionRunCoordinator } from "@hittab/core/session/run-coordinator"
import { SessionRunner } from "@hittab/core/session/runner/index"
import { SessionRunnerLLM } from "@hittab/core/session/runner/llm"
import { SessionRunnerModel } from "@hittab/core/session/runner/model"
import { Tool } from "@hittab/core/tool"
import { SessionTable } from "@hittab/core/session/sql"
import { SessionStore } from "@hittab/core/session/store"
import { Location } from "@hittab/core/location"
import { InstructionBuiltIns } from "@hittab/core/instructions/builtins"
import { InstructionDiscovery } from "@hittab/core/instruction-discovery"
import { Instructions } from "@hittab/core/instructions/index"
import { SkillInstructions } from "@hittab/core/skill/instructions"
import { ReferenceInstructions } from "@hittab/core/reference/instructions"
import { McpInstructions } from "@hittab/core/mcp/instructions"
import { PluginSupervisor } from "@hittab/core/plugin/supervisor"
import { Plugin } from "@hittab/core/plugin"
import { PluginHooks } from "@hittab/core/plugin/hooks"
import { OptimizePlugin } from "@hittab/core/plugin/optimize"
import { IdentityPlugin } from "@hittab/core/plugin/identity"
import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect, Layer, Option, Tracer } from "effect"
import path from "node:path"
import { testEffect } from "./lib/effect"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { promptLocationNode } from "./fixture/prompt-location"
import { permissionLayer } from "./lib/permission"
import { agentHost, modelHost, host, noProviders } from "./plugin/host"
import { languageModel } from "../../ai/test/lib/model"

const cassetteName = "session-runner/openai-chat-streams-text"
const cassetteDirectory = path.resolve(import.meta.dir, "fixtures/recordings")
if (process.env.RECORD === "true") {
  if (process.env.CI !== undefined) throw new Error("Unset CI before recording HTTP cassettes")
  HttpRecorder.removeCassetteSync(cassetteName, { directory: cassetteDirectory })
}
const cassette = HttpRecorder.layerFetch(cassetteName, { directory: cassetteDirectory })
const client = AI.layer.pipe(Layer.provide(cassette))
const permission = permissionLayer()
const model = languageModel({
  id: "gpt-4o-mini",
  provider: "openai",
  api: ChatCompletions.with({
    baseURL: "https://api.openai.com/v1",
    auth: Provider.apiKey("OPENAI_API_KEY"),
    metadataKey: "openai",
  }),
  auth: { type: "key", key: Secret.make(process.env.OPENAI_API_KEY ?? "fixture") },
  options: { maxTokens: 20, temperature: 0 },
  capabilities: { cache: { affinity: true } },
})
const models = Layer.mock(SessionRunnerModel.Service)({
  select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
  resolve: () =>
    Effect.succeed(
      SessionRunnerModel.resolved(model, {
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        cost: [],
        limit: { context: 200_000, output: 20 },
      }),
    ),
})
const systemContext = Layer.mock(InstructionBuiltIns.Service, { load: () => Effect.succeed(Instructions.empty) })
const instructionContext = Layer.mock(InstructionDiscovery.Service, {
  project: true,
  global: true,
  claude: true,
  load: () => Effect.succeed(Instructions.empty),
})
const skillInstructions = Layer.mock(SkillInstructions.Service, { load: () => Effect.succeed(Instructions.empty) })
const referenceInstructions = Layer.mock(ReferenceInstructions.Service, {
  load: () => Effect.succeed(Instructions.empty),
})
const mcpInstructions = Layer.mock(McpInstructions.Service, { load: () => Effect.succeed(Instructions.empty) })
const config = Config.testLayer()
const promptModels = Layer.mock(Model.Service, {
  get: () => Effect.undefined,
  all: () => Effect.succeed([]),
  available: () => Effect.succeed([]),
  default: () => Effect.undefined,
  small: () => Effect.undefined,
})
const runnerLayer = (aiClient: Layer.Layer<AI.Service>) =>
  AppNodeBuilder.build(SessionRunnerLLM.node, [
    Snapshot.node.replace(Snapshot.noopLayer),
    LayerNodePlatform.aiClient.replace(aiClient),
    SessionRunnerModel.node.replace(models),
    InstructionBuiltIns.node.replace(systemContext),
    InstructionDiscovery.node.replace(instructionContext),
    Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
    SkillInstructions.node.replace(skillInstructions),
    ReferenceInstructions.node.replace(referenceInstructions),
    McpInstructions.node.replace(mcpInstructions),
    Config.node.replace(config),
    Permission.node.replace(permission),
    PluginSupervisor.node.replace(Layer.empty),
    Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
  ])
const execution = (aiClient: Layer.Layer<AI.Service>) =>
  Layer.effect(
    SessionExecution.Service,
    Effect.gen(function* () {
      const sessionRunner = yield* SessionRunner.Service
      const coordinator = yield* SessionRunCoordinator.make<Session.ID, SessionRunner.RunError>({
        drain: (sessionID, force) =>
          sessionRunner.drain({ sessionID, at: { _tag: "Fresh", forced: force } }).pipe(Effect.asVoid),
      })
      return SessionExecution.Service.of({
        active: coordinator.active,
        isActive: coordinator.isActive,
        resume: coordinator.run,
        wake: coordinator.wake,
        // The in-memory doorbell never hears SQLite rings, so a poke rings it.
        poke: (sessionID) => coordinator.wake(sessionID),
        interrupt: (sessionID) => coordinator.interrupt(sessionID),
        awaitIdle: coordinator.awaitIdle,
      })
    }),
  ).pipe(Layer.provide(runnerLayer(aiClient)), Layer.orDie)
const testLayer = (aiClient: Layer.Layer<AI.Service>) =>
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionProjector.node,
      SessionStore.node,
      Agent.node,
      Model.node,
      PluginHooks.node,
      Tool.node,
      SessionRunnerModel.node,
      InstructionBuiltIns.node,
      InstructionDiscovery.node,
      SkillInstructions.node,
      ReferenceInstructions.node,
      Config.node,
      Snapshot.node,
      SessionRunnerLLM.node,
      Session.node,
    ]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      LocationServiceMap.node.replace(promptLocationNode),
      LayerNodePlatform.aiClient.replace(aiClient),
      Permission.node.replace(permission),
      Model.node.replace(promptModels),
      SessionRunnerModel.node.replace(models),
      InstructionBuiltIns.node.replace(systemContext),
      InstructionDiscovery.node.replace(instructionContext),
      Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
      SkillInstructions.node.replace(skillInstructions),
      ReferenceInstructions.node.replace(referenceInstructions),
      Config.node.replace(config),
      Snapshot.node.replace(Snapshot.noopLayer),
      PluginSupervisor.node.replace(Layer.empty),
      Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
      SessionExecution.node.replace(execution(aiClient)),
    ],
  )
const spans: Tracer.NativeSpan[] = []
const tracer = Tracer.make({
  span(options) {
    const span = new Tracer.NativeSpan(options)
    spans.push(span)
    return span
  },
})
const it = testEffect(testLayer(client).pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer))))
const sessionID = Session.ID.make("ses_runner_recorded")

describe("SessionRunnerLLM recorded", () => {
  it.effect("executes one recorded prompt through the recorded HTTP transport", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service
      const models = yield* Model.Service
      const hooks = yield* PluginHooks.Service
      yield* agents.transform((editor) =>
        editor.update(Agent.ID.make("build"), (agent) => {
          agent.mode = "primary"
          agent.permissions.push({ action: "execute", resource: "*", effect: "deny" })
        }),
      )
      const pluginHost = host({
        agent: agentHost(agents),
        model: modelHost(models),
        provider: noProviders,
        session: { hook: (name, callback) => hooks.register("session", name, callback) },
      })
      yield* Effect.forEach(OptimizePlugin.Plugins, (plugin) => plugin.effect(pluginHost), { discard: true })
      yield* IdentityPlugin.Plugin.effect(pluginHost)
      const { db } = yield* Database.Service
      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: Project.ID.global,
          slug: "test",
          directory: "/project",
          title: "test",
          version: "test",
        })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
      const session = yield* Session.Service
      const prompt = yield* session.prompt({
        sessionID,
        text: "Say hello in one short sentence.",
        resume: false,
      })

      yield* session.resume(sessionID)

      const messages = yield* session.context(sessionID)
      expect(messages).toHaveLength(2)
      expect(messages[0]).toMatchObject({ id: prompt.id, type: "user", text: "Say hello in one short sentence." })
      expect(messages[1]).toMatchObject({ type: "assistant", agent: "build", finish: "stop" })
      expect(messages[1]?.type === "assistant" ? messages[1].content : []).toMatchObject([
        { type: "text", text: "Hello!" },
      ])
      expect(
        (yield* db
          .select({ type: EventTable.type })
          .from(EventTable)
          .where(eq(EventTable.aggregate_id, sessionID))
          .orderBy(EventTable.seq)
          .all()).map((event) => event.type),
      ).toEqual([
        "session.inbox.enqueued.1",
        "session.instructions.updated.2",
        "session.inbox.delivered.1",
        "session.step.started.1",
        "session.step.first-token.1",
        "session.text.started.1",
        "session.text.ended.1",
        "session.step.streamed.1",
        "session.step.ended.1",
      ])

      // The turn is its own trace, every span in it names the session, and the attempt names the model and tokens.
      const drain = spans.find((span) => span.name === "SessionRunner.drain")
      expect(drain).toBeDefined()
      expect(Option.isNone(drain!.parent)).toBe(true)
      const turn = spans.filter((span) => span.traceId === drain!.traceId)
      expect(turn.filter((span) => span.attributes.get("session.id") !== sessionID).map((span) => span.name)).toEqual(
        [],
      )
      const attempt = turn.find((span) => span.name === "SessionStep.attempt")
      expect(Object.fromEntries(attempt?.attributes ?? [])).toMatchObject({
        "gen_ai.agent.name": "build",
        "gen_ai.provider.name": "openai",
        "gen_ai.request.model": "gpt-4o-mini",
        "gen_ai.response.finish_reasons": ["stop"],
        "gen_ai.usage.input_tokens": 465,
        "gen_ai.usage.output_tokens": 2,
        "hittab.usage.cost_usd": 0,
      })
      expect(attempt?.attributes.get("hittab.llm.first_output_ms")).toBeNumber()
      // The provider stream has its own span under the attempt, so model time splits from tool time.
      const stream = turn.find((span) => span.name === "LLM.stream")
      expect(Option.getOrUndefined(stream!.parent)?.spanId).toBe(attempt!.spanId)
      expect(Object.fromEntries(stream!.attributes)).toMatchObject({
        "gen_ai.provider.name": "openai",
        "gen_ai.request.model": "gpt-4o-mini",
      })
      expect(stream!.status._tag).toBe("Ended")
    }).pipe(Effect.withSpan("fixture.request")),
  )
})
