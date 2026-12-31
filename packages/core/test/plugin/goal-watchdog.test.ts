import { describe, expect } from "bun:test"
import { DateTime, Duration, Effect, Option, Queue, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { Plugin } from "@hittab/plugin/effect"
import type { CommandDefinition } from "@hittab/plugin/effect/command"
import { Event } from "@hittab/schema/event"
import { Goal } from "@hittab/schema/goal"
import { Database } from "@hittab/core/database/database"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Location } from "@hittab/core/location"
import { GoalPlugin } from "@hittab/core/plugin/goal"
import { Session } from "@hittab/core/session"
import { SessionContext } from "@hittab/core/session/context"
import type { SessionEvent } from "@hittab/core/session/event"
import type { SessionMessage } from "@hittab/core/session/message"
import { SessionStore } from "@hittab/core/session/store"
import { SessionTrouble } from "@hittab/core/session/trouble"
import type { SessionError } from "@hittab/schema/session-error"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { tempLocationLayer } from "../fixture/location"
import { offlineModels } from "../fixture/models"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Session.node, Database.node, SessionContext.node, SessionStore.node]), [
    Location.node.replace(tempLocationLayer),
    offlineModels,
  ]),
)
const sessionID = Session.ID.make("ses_goal_watchdog")
// A subagent working for the goal Session, and the subagent's own subagent.
const child = Session.ID.make("ses_goal_watchdog_child")
const grandchild = Session.ID.make("ses_goal_watchdog_grandchild")
const unrelated = Session.ID.make("ses_goal_watchdog_unrelated")
const parents: Record<string, Session.ID | undefined> = { [child]: sessionID, [grandchild]: child }

type Execution = SessionEvent.Execution.Started | SessionEvent.Execution.Succeeded
type Watched = Execution | SessionEvent.Execution.Failed | SessionEvent.Step.Started | SessionEvent.Step.Ended

const execution = (type: Execution["type"]): Execution => ({
  id: Event.ID.create(),
  created: 0,
  durable: { aggregateID: sessionID, seq: Event.Seq.make(0), version: Event.Version.make(1) },
  type,
  data: { sessionID },
})

// SAFETY: the plugin reads only the type and Session ID of a step event.
const step = (stepSessionID: Session.ID) =>
  ({ type: "session.step.started", data: { sessionID: stepSessionID } }) as unknown as SessionEvent.Step.Started

const down: SessionError.Error = { type: "provider.internal", message: "The model isn't available right now." }

/**
 * Runs the goal plugin against stubbed domains: plugin storage in memory, and RPC that records what it publishes.
 * `before` is what an earlier server process left: its goal, how the Session last ended, and whether it was running.
 */
const run = Effect.fnUntraced(function* (
  seed?: Goal.State,
  before: { readonly end?: Pick<SessionMessage.Idle, "outcome" | "error">; readonly running?: boolean } = {},
) {
  const stored = new Map<string, Schema.Json>(seed ? [[`session:${sessionID}`, seed]] : [])
  const changed: unknown[] = []
  const handlers: {
    get?: (input: { sessionID: string }) => Effect.Effect<Goal.State | null>
    edit?: (input: { sessionID: string; objective: string }) => Effect.Effect<{ readonly problem?: string }>
  } = {}
  const told: string[] = []
  const resumed: string[] = []
  const events = yield* Queue.unbounded<Watched>()
  const sessions = yield* Session.Service
  const store = yield* SessionStore.Service
  const commands: CommandDefinition[] = []
  const info = (id: Session.ID) =>
    // SAFETY: the plugin reads only the id, parent, title and creation time of a Session.
    ({
      id,
      parentID: parents[id],
      title: "Release",
      time: { created: DateTime.makeUnsafe(0) },
    }) as unknown as Session.Info
  const session: Partial<Plugin.Context["session"]> = {
    // SAFETY: these tests drive the plugin through events and commands, not its session hooks.
    hook: (() => Effect.void) as never,
    get: (input) => Effect.sync(() => info(input.sessionID)),
    update: () => Effect.void,
    synthetic: ((input: { description?: string; text: string }) =>
      Effect.sync(() => void told.push(`${input.description}\n${input.text}`))) as never,
  }
  yield* GoalPlugin.Plugin.effect(
    host({
      session,
      storage: {
        get: (key) => Effect.sync(() => stored.get(key)),
        set: (key, value) => Effect.sync(() => void stored.set(key, value)),
        remove: (key) => Effect.sync(() => void stored.delete(key)),
        scan: (options) =>
          Effect.sync(() => ({
            entries: [...stored].flatMap(([key, value]) => (key.startsWith(options.prefix) ? [{ key, value }] : [])),
          })),
      },
      rpc: Object.assign(
        () => {
          throw new Error("unused rpc.client")
        },
        {
          // SAFETY: the goal plugin registers one RPC, whose handlers and `changed` events these tests observe.
          register: ((_definition: unknown, registered: typeof handlers) =>
            Effect.sync(() => {
              Object.assign(handlers, registered)
              return {
                dispose: Effect.void,
                events: { emit: (_name: string, data: unknown) => Effect.sync(() => void changed.push(data)) },
              }
            })) as never,
        },
      ),
      // SAFETY: the plugin only filters the stream by event type.
      event: { subscribe: () => Stream.fromQueue(events) as never },
      command: {
        list: () => Effect.die("unused command.list"),
        transform: (callback) =>
          Effect.sync(() => callback({ add: (definition) => void commands.push(definition) })) as never,
        reload: () => Effect.die("unused command.reload"),
      },
    }),
  ).pipe(
    Effect.provideService(Session.Service, {
      ...sessions,
      resume: (id) => Effect.sync(() => void resumed.push(id)),
      // SAFETY: the plugin reads only how the Session last ended.
      messages: () => Effect.succeed(before.end ? [{ type: "idle", ...before.end } as SessionMessage.Idle] : []),
    }),
    Effect.provideService(SessionStore.Service, {
      ...store,
      listSuspended: () => Effect.succeed(before.running ? [sessionID] : []),
    }),
  )
  // Let the forked event watcher and startup sweep start.
  yield* Effect.yieldNow
  return {
    goal: () => Option.getOrUndefined(Schema.decodeUnknownOption(Goal.State)(stored.get(`session:${sessionID}`))),
    changed,
    told,
    resumed,
    edit: (objective: string) =>
      handlers.edit?.({ sessionID, objective }) ?? Effect.die("the goal RPC was not registered"),
    get: () => handlers.get?.({ sessionID }) ?? Effect.die("the goal RPC was not registered"),
    command: (text: string) =>
      Effect.forEach(commands, (definition) =>
        definition.execute({ sessionID, prompt: { text }, delivery: "steer" }).pipe(Effect.orDie),
      ),
    emit: (type: Execution["type"]) =>
      Queue.offer(events, execution(type)).pipe(Effect.andThen(Effect.yieldNow), Effect.andThen(Effect.yieldNow)),
    step: (stepSessionID: Session.ID) =>
      Queue.offer(events, step(stepSessionID)).pipe(Effect.andThen(Effect.yieldNow), Effect.andThen(Effect.yieldNow)),
    /** One more run that ends with an error, after an answer of the AI if `answered`. */
    fail: Effect.fnUntraced(function* (error: SessionError.Error, answered = false) {
      yield* Queue.offer(events, execution("session.execution.started"))
      // SAFETY: the plugin reads only the type and data of these events.
      if (answered)
        yield* Queue.offer(events, { type: "session.step.ended", data: { sessionID } } as unknown as SessionEvent.Step.Ended)
      yield* Queue.offer(events, {
        type: "session.execution.failed",
        data: { sessionID, error },
      } as unknown as SessionEvent.Execution.Failed)
      yield* Effect.repeat(Effect.yieldNow, { times: 20 })
    }),
  }
})

describe("goal plugin waiting", () => {
  it.effect("advances the goal revision on pause and resume within one clock tick", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      const original = yield* plugin.get()
      yield* plugin.command("pause")
      const paused = yield* plugin.get()
      yield* plugin.command("resume")
      const resumed = yield* plugin.get()
      expect(paused!.updatedAt).toBeGreaterThan(original!.updatedAt)
      expect(resumed!.updatedAt).toBeGreaterThan(paused!.updatedAt)
      expect(resumed).toEqual(plugin.goal() ?? null)
    }),
  )

  const earlier: Goal.State = {
    id: "goal-earlier",
    objective: "Ship the release",
    status: "active",
    rounds: 1,
    maxRounds: 50,
    left: ["Tell the customers"],
    boot: "an-earlier-process",
    updatedAt: 0,
  }

  it.effect("goes on with a goal that waited when the server restarted", () =>
    Effect.gen(function* () {
      const plugin = yield* run(earlier, { end: { outcome: "succeeded" } })
      // Its background work may still wake the Session.
      expect(plugin.goal()).toMatchObject({ status: "active", maxRounds: GoalPlugin.MAX_ROUNDS })
      expect(plugin.goal()?.boot).not.toBe(earlier.boot)
      expect(plugin.told).toEqual([])

      yield* TestClock.adjust(GoalPlugin.RESTART_LIMIT)
      expect(plugin.goal()).toMatchObject({ status: "active", rounds: 2 })
      expect(plugin.told).toHaveLength(1)
      expect(plugin.told[0]).toStartWith("Still to do\n○ Tell the customers\nCarrying on.\n")
      expect(plugin.told[0]).toContain("HitTab restarted while this goal was waiting.")
    }),
  )

  it.effect("leaves a goal to the Session the restart brings back", () =>
    Effect.gen(function* () {
      const plugin = yield* run(earlier, { running: true, end: { outcome: "failed", error: down } })
      yield* TestClock.adjust(GoalPlugin.WAIT_LIMIT)
      expect(plugin.goal()).toMatchObject({ status: "active", rounds: 1 })
      expect(plugin.told).toEqual([])
      expect(plugin.resumed).toEqual([])
    }),
  )

  it.effect("picks up a goal that was waiting for the AI service when the server restarted", () =>
    Effect.gen(function* () {
      const plugin = yield* run({ ...earlier, retryAt: 5 }, { end: { outcome: "failed", error: down } })
      expect(plugin.goal()?.retryAt).toBe(60_000)
      yield* TestClock.adjust(Duration.minutes(1))
      expect(plugin.resumed).toEqual([sessionID])
      expect(plugin.told).toEqual([])
    }),
  )

  it.effect("keeps a goal paused that the restart can't bring back, or that the user stopped", () =>
    Effect.gen(function* () {
      const crashed = yield* run(earlier, { end: { outcome: "failed", error: { type: "aborted", message: "Too often." } } })
      expect(crashed.goal()).toMatchObject({ status: "paused", reason: "Too often." })
      const stopped = yield* run(earlier, { end: { outcome: "interrupted" } })
      expect(stopped.goal()).toMatchObject({ status: "paused", stopped: true })
    }),
  )

  it.effect("tries again by itself while the AI service is down", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      yield* plugin.fail(down)
      expect(plugin.goal()).toMatchObject({ status: "active", retryAt: 60_000 })
      yield* TestClock.adjust(Duration.seconds(59))
      expect(plugin.resumed).toEqual([])
      yield* TestClock.adjust(Duration.seconds(1))
      expect(plugin.resumed).toEqual([sessionID])
      // It continues from the history, so the chat gets no extra message.
      expect(plugin.told).toHaveLength(1)

      // Each new try waits longer, and one that works starts the count over.
      yield* plugin.emit("session.execution.started")
      expect(plugin.goal()?.retryAt).toBeUndefined()
      yield* plugin.fail(down)
      expect(plugin.goal()?.retryAt).toBe(3 * 60_000)
      yield* plugin.fail({ ...down, retryAfterMs: 3_600_000 })
      expect(plugin.goal()?.retryAt).toBe(61 * 60_000)
      yield* plugin.fail(down, true)
      expect(plugin.goal()?.retryAt).toBe(2 * 60_000)

      yield* Effect.forEach(Array.from({ length: GoalPlugin.MAX_RETRIES }), () => plugin.fail(down))
      expect(plugin.goal()).toMatchObject({ status: "paused", reason: SessionTrouble.words(down) })
    }),
  )

  it.effect("pauses on a failure that only the user can fix, and never tries again after they paused", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      yield* plugin.fail({ type: "provider.auth", message: "The key is wrong." })
      expect(plugin.goal()).toMatchObject({ status: "paused", reason: SessionTrouble.words({ type: "provider.auth", message: "The key is wrong." }) })

      yield* plugin.command("resume")
      yield* plugin.fail(down)
      yield* plugin.command("pause")
      yield* TestClock.adjust(Duration.hours(1))
      expect(plugin.resumed).toEqual([])
      expect(plugin.goal()).toMatchObject({ status: "paused", reason: "Paused by the user" })
    }),
  )

  it.effect("goes on with a goal that sits idle past the limit, and not while the Session keeps running", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      expect(plugin.goal()).toMatchObject({ status: "active" })

      // Waiting on background work: the execution ended with the goal still active.
      yield* plugin.emit("session.execution.succeeded")
      yield* TestClock.adjust(Duration.subtract(GoalPlugin.WAIT_LIMIT, Duration.minutes(1)))
      // The background work reports: the Session runs again, which cancels the wait.
      yield* plugin.emit("session.execution.started")
      yield* TestClock.adjust(Duration.minutes(5))
      expect(plugin.goal()).toMatchObject({ status: "active" })

      const before = plugin.told.length
      yield* plugin.emit("session.execution.succeeded")
      yield* TestClock.adjust(GoalPlugin.WAIT_LIMIT)
      expect(plugin.goal()).toMatchObject({ status: "active", rounds: 1, stalls: 1 })
      expect(plugin.told).toHaveLength(before + 1)
      expect(plugin.told.at(-1)).toContain("has reported back for 30 minutes")

      // Waking it over and over helps nobody.
      yield* plugin.emit("session.execution.succeeded")
      yield* TestClock.adjust(GoalPlugin.WAIT_LIMIT)
      yield* plugin.emit("session.execution.succeeded")
      yield* TestClock.adjust(GoalPlugin.WAIT_LIMIT)
      expect(plugin.told).toHaveLength(before + 2)
      expect(plugin.goal()).toMatchObject({ status: "paused", reason: "What the goal waited for never reported back" })
    }),
  )

  it.effect("keeps waiting while a descendant Session keeps running steps", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      yield* plugin.emit("session.execution.succeeded")

      // A subagent below the goal Session works past the limit; each of its steps restarts the wait.
      yield* TestClock.adjust(Duration.subtract(GoalPlugin.WAIT_LIMIT, Duration.minutes(1)))
      yield* plugin.step(child)
      yield* TestClock.adjust(Duration.subtract(GoalPlugin.WAIT_LIMIT, Duration.minutes(1)))
      yield* plugin.step(grandchild)
      yield* TestClock.adjust(Duration.subtract(GoalPlugin.WAIT_LIMIT, Duration.minutes(1)))
      expect(plugin.goal()).toMatchObject({ status: "active", rounds: 0 })

      // Another Session's steps say nothing about this goal's work.
      yield* plugin.step(unrelated)
      yield* TestClock.adjust(Duration.minutes(2))
      expect(plugin.goal()).toMatchObject({ status: "active", rounds: 1 })
    }),
  )

  it.effect("never overwrites what the user did after the loop decided", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      yield* plugin.command("Ship the release")
      yield* plugin.emit("session.execution.succeeded")
      yield* plugin.command("pause")

      // The wait was decided on the active goal; the user's pause since then wins.
      yield* TestClock.adjust(GoalPlugin.WAIT_LIMIT)
      expect(plugin.goal()).toMatchObject({ status: "paused", reason: "Paused by the user" })
    }),
  )

  it.effect("serves the goal over RPC and publishes every change", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      expect(yield* plugin.get()).toBeNull()

      yield* plugin.command("Ship the release")
      yield* plugin.command("pause")
      expect(yield* plugin.get()).toMatchObject({ objective: "Ship the release", status: "paused" })
      yield* plugin.command("clear")

      expect(yield* plugin.get()).toBeNull()
      expect(plugin.changed).toMatchObject([
        { sessionID, goal: { objective: "Ship the release", status: "active" } },
        { sessionID, goal: { status: "paused", reason: "Paused by the user" } },
        { sessionID, goal: null },
      ])
    }),
  )

  it.effect("rewords a goal, and tells the model unless it is paused", () =>
    Effect.gen(function* () {
      const plugin = yield* run()
      expect(yield* plugin.edit("Anything")).toEqual({ problem: "No goal is set." })
      yield* plugin.command("Ship the release")
      expect(yield* plugin.edit("  ")).toEqual({ problem: "Write what the goal is." })

      const before = plugin.told.length
      expect(yield* plugin.edit(" Ship it on Friday ")).toEqual({})
      expect(yield* plugin.get()).toMatchObject({ objective: "Ship it on Friday", status: "active", rounds: 1 })
      // It hears both versions, so that it knows which work still counts.
      expect(plugin.told.slice(before)).toHaveLength(1)
      expect(plugin.told.at(-1)).toStartWith("Goal changed: Ship it on Friday\n")
      expect(plugin.told.at(-1)).toContain("Before, it was:\n\n<untrusted_objective>\nShip the release\n")
      expect(plugin.told.at(-1)).toContain("Do not start over")

      yield* plugin.command("pause")
      expect(yield* plugin.edit("Ship it on Monday")).toEqual({})
      expect(yield* plugin.edit("Ship it on Tuesday")).toEqual({})
      expect(yield* plugin.get()).toMatchObject({ objective: "Ship it on Tuesday", status: "paused" })
      expect(plugin.told).toHaveLength(before + 1)
      // Resuming tells it of the change, from the last words it knew.
      yield* plugin.command("resume")
      expect(plugin.told.at(-1)).toContain("<untrusted_objective>\nShip it on Tuesday\n")
      expect(plugin.told.at(-1)).toContain("Before, it was:\n\n<untrusted_objective>\nShip it on Friday\n")
      expect((yield* plugin.get())?.previous).toBeUndefined()
    }),
  )
})
