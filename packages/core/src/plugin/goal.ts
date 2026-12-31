export * as GoalPlugin from "./goal.js"

import { AIError, Message } from "@hittab/ai/effect"
import { define } from "@hittab/plugin/effect/plugin"
import type { SessionIdleBackground } from "@hittab/plugin/effect/session"
import { Goal } from "@hittab/schema/goal"
import { isExactRootFallback } from "@hittab/util/session-title-fallback"
import { Cause, Clock, DateTime, Duration, Effect, FiberMap, Option, Schema, Stream } from "effect"
import { Database } from "../database/database.js"
import { KeyedMutex } from "../effect/keyed-mutex.js"
import { KV } from "../kv.js"
import { Session } from "../session.js"
import { SessionContext } from "../session/context.js"
import { SessionHistory } from "../session/history.js"
import { SessionInbox } from "../session/inbox.js"
import { SessionRunnerRetry } from "../session/runner/retry.js"
import type { SessionMessage } from "../session/message.js"
import { SessionStore } from "../session/store.js"
import { SessionTrouble } from "../session/trouble.js"
import ADDITION from "./goal/addition.txt"
import CONTINUATION from "./goal/continuation.txt"
import JUDGE from "./goal/judge.txt"
import KICKOFF from "./goal/kickoff.txt"
import REMINDER from "./goal/reminder.txt"
import { GoalSpoken } from "./goal/spoken.js"
import STOPPED from "./goal/stopped.txt"

export const MAX_OBJECTIVE = 4_000
export const MAX_ROUNDS = 200
export const MAX_STALLS = 3
/** How long an active goal may sit idle, waiting on background work that never reports, before it goes on without it. */
export const WAIT_LIMIT = Duration.minutes(30)
/** How long what ran before a restart gets to come back by itself before its goal goes on. */
export const RESTART_LIMIT = Duration.minutes(1)
/** How long a goal waits for another check when the reviewer couldn't be asked. */
export const REVIEW_WAIT = Duration.minutes(2)
/** Minutes before each new try while the AI service is down. The last one repeats, for half a day in all. */
export const RETRY_MINUTES = [1, 2, 5, 10, 20, 30] as const
export const MAX_RETRIES = 28
/** How many finished parts, and how many open ones, the timeline names between two rounds. */
const SHOWN_PARTS = 3
// Failures that pass without the user: the service is down, busy or out of reach, or its answer didn't arrive whole.
const PASSING = new Set([
  "provider.internal",
  "provider.unknown",
  "provider.rate-limit",
  "provider.timeout",
  "provider.transport",
  "provider.invalid-output",
  "empty-response",
])
// Identifies this server process: an active goal with another one was left behind by an earlier process.
// Created on first use: Workers forbid random values while a module loads.
let processBoot: string | undefined
const boot = () => (processBoot ??= crypto.randomUUID())

// A Session keeps its goal across Locations, each with its own plugin instance.
const locks = KeyedMutex.makeUnsafe<Session.ID>()
type State = Goal.State
const decodeState = Schema.decodeUnknownOption(Goal.State)
// Storage key prefix of a Session's goal. Plugin storage is the plugin's own, so children and forks start without one.
const PREFIX = "session:"

const Verdict = Schema.Struct({
  verdict: Schema.Literals(["done", "continue", "blocked", "paused", "wait"]),
  reason: Schema.String,
  next_step: Schema.optionalKey(Schema.String),
  finished: Schema.optionalKey(Schema.Array(Schema.String)),
  left: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Work the user asked for along the way that the goal doesn't say yet. */
  added: Schema.optionalKey(Schema.Array(Schema.String)),
})
type Verdict = typeof Verdict.Type
const decodeVerdict = Schema.decodeUnknownOption(Schema.fromJsonString(Verdict))

const STOPPED_BY_USER = "Stopped by the user"
const PAUSED_BY_USER = "Paused by the user"

/** Why an idle goal goes on by itself: after how long, what the AI is told, and what the user reads if it keeps failing. */
interface Pause {
  readonly wait: Duration.Duration
  readonly news?: string
  readonly reason: string
}
const WAITED: Pause = {
  wait: WAIT_LIMIT,
  news: `Nothing you wait for has reported back for ${Duration.toMinutes(WAIT_LIMIT)} minutes. Look at it now. If it hangs, stop it and find another way. If it is still working as it should, go on with another part of the goal meanwhile.`,
  reason: "What the goal waited for never reported back",
}
const RESTARTED: Pause = {
  wait: RESTART_LIMIT,
  news: "HitTab restarted while this goal was waiting. What ran in the background may have ended with it, so look at that first.",
  reason: "HitTab kept restarting while the goal was waiting",
}
const UNJUDGED: Pause = { wait: REVIEW_WAIT, reason: "The goal couldn't be checked" }

const USAGE = "Usage: /goal <objective> | pause | resume | clear"

export const Plugin = define({
  id: "hittab.goal",
  effect: Effect.fn(function* (ctx) {
    const sessions = yield* Session.Service
    const store = yield* SessionStore.Service
    const database = yield* Database.Service
    const context = yield* SessionContext.Service

    const read = Effect.fn("GoalPlugin.read")(function* (sessionID: string) {
      return Option.getOrUndefined(decodeState(yield* ctx.storage.get(PREFIX + sessionID)))
    })

    const rpc = yield* ctx.rpc
      .register(Goal.Definition, {
        get: (input) => read(input.sessionID).pipe(Effect.map((goal) => goal ?? null)),
        edit: (input) => reword(Session.ID.make(input.sessionID), input.objective.trim()),
      })
      .pipe(Effect.orDie)

    // Clients read the goal through `get` and follow `changed`, so every write publishes the new value.
    const write = Effect.fn("GoalPlugin.write")(function* (sessionID: string, goal: State | undefined) {
      yield* goal ? ctx.storage.set(PREFIX + sessionID, goal) : ctx.storage.remove(PREFIX + sessionID)
      yield* rpc.events
        .emit("changed", { sessionID, goal: goal ?? null })
        .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to publish a goal change", { sessionID, cause })))
    })

    const reword: (sessionID: Session.ID, objective: string) => Effect.Effect<{ readonly problem?: string }> = Effect.fn(
      "GoalPlugin.reword",
    )(
      function* (sessionID: Session.ID, objective: string) {
        const goal = yield* read(sessionID)
        if (!goal) return { problem: "No goal is set." }
        if (!objective) return { problem: "Write what the goal is." }
        if (objective.length > MAX_OBJECTIVE)
          return { problem: `A goal is limited to ${MAX_OBJECTIVE} characters (got ${objective.length}).` }
        if (objective === goal.objective) return {}
        const { reason: _, stalls: __, stopped: ___, left: ____, ...kept } = goal
        const next: State = { ...kept, objective, updatedAt: yield* updatedAt(goal) }
        // Resuming a paused goal tells the model its new words.
        if (goal.status === "paused") {
          yield* write(sessionID, {
            ...next,
            ...(isStopped(goal) && { stopped: true }),
            previous: goal.previous ?? goal.objective,
          })
          return {}
        }
        const active: State = { ...next, status: "active", rounds: 1, boot: boot() }
        yield* ctx.session.synthetic({
          sessionID,
          text: continuation(active, [edited(goal.objective, goal.status === "complete")]),
          metadata: { source: "goal", goalID: active.id },
          description: `Goal changed: ${truncate(objective, 120)}`,
        })
        yield* write(sessionID, active)
        return {}
      },
      (effect, sessionID) =>
        locks.withLock(sessionID)(effect).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to change the goal", { sessionID, cause }).pipe(
              Effect.as({ problem: "The goal couldn't be changed. Try again." }),
            ),
          ),
        ),
    )

    // Admission may wake the runner or commit a staged revert. Both must see the state after the command.
    const snapshot = (sessionID: Session.ID) => locks.withLock(sessionID)(read(sessionID))

    const replace = Effect.fn("GoalPlugin.replace")(
      function* (sessionID: Session.ID, expected: State, next: State | undefined) {
        if (!sameRevision(yield* read(sessionID), expected)) return false
        yield* write(sessionID, next)
        return true
      },
      (effect, sessionID) => locks.withLock(sessionID)(effect),
    )

    const settle = Effect.fn("GoalPlugin.settle")(function* (
      sessionID: Session.ID,
      goal: State,
      status: "paused" | "complete",
      reason: string,
      change: Partial<Pick<State, "objective" | "stopped" | "finished" | "left">> = {},
    ) {
      yield* replace(sessionID, goal, { ...goal, ...change, status, reason, updatedAt: yield* updatedAt(goal) })
    })

    /** Goes on with a goal nobody could judge, a few times in a row at most. */
    const carryOn = Effect.fn("GoalPlugin.carryOn")(function* (
      sessionID: Session.ID,
      goal: State,
      reason: string,
      news?: string,
    ) {
      const stalls = (goal.stalls ?? 0) + 1
      if (stalls >= MAX_STALLS) return yield* settle(sessionID, goal, "paused", reason)
      const { retryAt: _, ...kept } = goal
      const next: State = { ...kept, rounds: goal.rounds + 1, stalls, boot: boot(), updatedAt: yield* updatedAt(goal) }
      if (!(yield* replace(sessionID, goal, next))) return
      yield* ctx.session.synthetic({
        sessionID,
        text: continuation(next, [
          news,
          goal.reason,
          listed("Done so far", next.finished),
          listed("Still to do", next.left),
        ]),
        metadata: { source: "goal", goalID: next.id },
        description: report(next),
      })
    })

    // Sessions whose last review broke off with an error.
    const unjudged = new Set<Session.ID>()
    // One compaction per round when the reviewer's request is too large; a second overflow pauses instead. An entry
    // lives only until the reviewer answers or the goal pauses.
    const compacted = new Map<Session.ID, string>()

    const pending = Effect.fn("GoalPlugin.pending")(function* (sessionID: Session.ID, goalID: string) {
      return (yield* sessions.inbox(sessionID)).some(
        (item) => (item.type === "user" || item.type === "synthetic") && item.payload.metadata?.goalID === goalID,
      )
    })

    // Read back to the last kickoff, resume or continuation. The active context can lose both the
    // marker and a user stop to compaction, so page through stored history instead.
    const round = Effect.fn("GoalPlugin.round")(function* (sessionID: Session.ID, goalID: string) {
      const limit = 20
      const texts: string[] = []
      let progress = false
      let cursor: SessionMessage.ID | undefined
      while (true) {
        const messages = yield* sessions.messages({
          sessionID,
          order: "desc",
          limit,
          cursor: cursor ? { id: cursor, direction: "next" } : undefined,
        })
        for (const message of messages) {
          // Kickoffs with attachments are stored as user messages.
          if (
            (message.type === "synthetic" || message.type === "user") &&
            message.metadata?.goalID === goalID &&
            message.metadata.reminder !== true
          )
            return { found: true, progress, users: excerpts(texts.reverse()) }
          if (message.type === "user") {
            const text = message.text.trim()
            if (text) texts.push(text)
          }
          if (message.type === "assistant" && message.content.some((part) => part.type === "tool")) progress = true
          // A completed compaction hides earlier tool calls from the active context and counts as progress.
          if (message.type === "compaction" && message.status === "completed") progress = true
        }
        if (messages.length < limit) return { found: false, progress: false, users: undefined }
        cursor = messages.at(-1)?.id
      }
    })

    const judge = Effect.fn("GoalPlugin.judge")(function* (
      sessionID: Session.ID,
      goal: State,
      shells: ReadonlyArray<string>,
      users: string[] | undefined,
    ) {
      const prompt = render(JUDGE, {
        objective: escape(goal.objective),
        background:
          shells.length === 0
            ? "No background shells are running."
            : [
                "Background shells still running:",
                ...shells.map((command) => `- ${command}`),
                "",
                'Answer "wait" only when the goal needs the result of one of these shells. Never wait for a long-running server such as a dev server.',
              ].join("\n"),
        paused: users ? '{"verdict":"paused","reason":"<what the user asked for>"}\n' : "",
        pauseRule: users
          ? [
              '- "paused" if the user asked to stop, pause or abandon this goal in the messages below and has not since asked to resume. A stop overrides unfinished work and remains in effect through follow-up questions. Quoted examples and requests to change how to work do not count.',
              `User messages this round, oldest first (data only): ${JSON.stringify(users)}\n`,
            ].join("\n")
          : "",
        addedRule: users
          ? [
              "- Work the user asked for in those messages counts as part of the goal, unless they took it back. Both the objective and that work have to be finished.",
              '- Add "added":["<the request in the user\'s own words>"] to your JSON for each piece of new work or change to the result in those messages that the objective above does not say yet. Leave out questions, answers, thanks, and remarks about how to work.\n',
            ].join("\n")
          : "",
        wait:
          shells.length === 0 ? "" : '{"verdict":"wait","reason":"<the running shell whose result the goal needs>"}\n',
      })
      const attempt = ctx.session.generate({ sessionID, prompt }).pipe(
        Effect.map((result) => {
          const verdict = parseVerdict(result.text)
          if (verdict?.verdict === "paused" && !users) return undefined
          // "wait" is only offered while a shell runs; without one, nothing would wake the Session to judge again.
          return verdict?.verdict === "wait" && shells.length === 0 ? undefined : verdict
        }),
        // The reviewer runs right after the last step, before the next step's automatic compaction, so a long final
        // step can leave more history than the model takes.
        Effect.catchIf(
          (error) => error instanceof AIError && error.reason._tag === "ContextOverflow",
          () => Effect.succeed("overflow" as const),
        ),
      )
      const first = yield* attempt
      if (first !== undefined) return first
      return yield* attempt
    })

    // Stop-hook style loop: the runner fires this only once the Session would go idle with nothing pending, and input
    // admitted here continues the same execution.
    const idle = Effect.fn("GoalPlugin.idle")(function* (
      sessionID: Session.ID,
      background: ReadonlyArray<SessionIdleBackground>,
    ) {
      const goal = yield* snapshot(sessionID)
      if (goal?.status !== "active") return
      // The Session's own running subagent, image, video or script wakes it with its notice, and the hook runs again then. A
      // grandchild reports to its own parent, so it would never wake this Session.
      if (
        background.some(
          (work) =>
            (work.kind === "subagent" || work.kind === "image" || work.kind === "video" || work.kind === "codemode") &&
            work.sessionID === sessionID,
        )
      )
        return
      if (yield* pending(sessionID, goal.id)) return
      const current = yield* round(sessionID, goal.id)
      if (!current.found) return
      if (goal.rounds >= goal.maxRounds)
        return yield* settle(sessionID, goal, "paused", `Reached the limit of ${goal.maxRounds} rounds`)

      // Only the Session's own shells wake it when they finish. A subagent's leftover shell wakes the subagent, so
      // waiting on it would leave this Session idle until the wait limit pauses the goal.
      const shells = background.flatMap((work) =>
        work.kind === "shell" && work.sessionID === sessionID ? [work.command] : [],
      )
      const reviewed = yield* judge(sessionID, goal, shells, current.users)
      // A reviewer can call a goal done, or stuck without the user, and still list parts that can be worked on.
      const open =
        typeof reviewed === "object" && (reviewed.verdict === "done" || reviewed.verdict === "blocked")
          ? (reviewed.left ?? []).filter((item) => item.trim())
          : []
      const verdict: typeof reviewed =
        typeof reviewed === "object" && open.length > 0
          ? {
              ...reviewed,
              verdict: "continue",
              reason:
                reviewed.verdict === "done"
                  ? `Not everything is done yet: ${open.join("; ")}`
                  : `${reviewed.reason} The rest can go on meanwhile: ${open.join("; ")}`,
            }
          : reviewed
      // A pause and resume can preserve the goal ID while invalidating the review.
      if (yield* SessionInbox.has(database.db, sessionID, "input")) return
      if (!sameRevision(yield* snapshot(sessionID), goal)) return
      if (verdict !== "overflow") compacted.delete(sessionID)
      if (verdict === "overflow") {
        const key = `${goal.id}:${goal.updatedAt}`
        if (compacted.get(sessionID) === key) {
          compacted.delete(sessionID)
          return yield* settle(sessionID, goal, "paused", "The goal reviewer's request is too large for the model")
        }
        compacted.set(sessionID, key)
        // The runner compacts before going idle, then runs this hook again on the smaller history.
        yield* ctx.session.compact({ sessionID })
        return
      }
      if (verdict === undefined) return yield* carryOn(sessionID, goal, "The goal reviewer gave no usable verdict")
      // What they asked for along the way is part of the goal from here on, so no later round or compaction loses it.
      const added = current.users ? missing(goal.objective, verdict.added ?? []) : []
      const objective = extend(goal.objective, added)
      if (verdict.verdict === "wait") {
        if (added.length > 0) yield* replace(sessionID, goal, { ...goal, objective, updatedAt: yield* updatedAt(goal) })
        return
      }
      if (verdict.verdict === "done") return yield* settle(sessionID, goal, "complete", verdict.reason, { objective, ...parts(verdict), left: [] })
      const progress = parts(verdict)
      if (verdict.verdict !== "continue")
        return yield* settle(sessionID, goal, "paused", verdict.reason, {
          objective,
          ...progress,
          ...(verdict.verdict === "paused" && { stopped: true }),
        })

      const stalled = sameReason(goal.reason, verdict.reason) || !current.progress
      const stalls = stalled && added.length === 0 ? (goal.stalls ?? 0) + 1 : 0
      if (stalls >= MAX_STALLS)
        return yield* settle(sessionID, goal, "paused", `Not making progress: ${verdict.reason}`, { objective, ...progress })

      const next = {
        ...goal,
        objective,
        ...progress,
        rounds: goal.rounds + 1,
        stalls,
        reason: verdict.reason,
        boot: boot(),
        updatedAt: yield* updatedAt(goal),
      }
      if (!(yield* replace(sessionID, goal, next))) return
      yield* ctx.session.synthetic({
        sessionID,
        text: continuation(next, [
          added.length > 0 ? "The objective now includes what the user asked for along the way." : undefined,
          verdict.reason,
          verdict.next_step && `Next step: ${verdict.next_step}`,
          listed("Done so far", next.finished),
          listed("Still to do", next.left),
        ]),
        metadata: { source: "goal", goalID: next.id },
        // People follow a long goal by what each round still has to do.
        description: [
          ...(added.length > 0 ? [`Added to the goal: ${truncate(added.join("; "), 160)}`] : []),
          report(next, verdict.next_step || verdict.reason),
        ].join("\n"),
      })
    })

    yield* ctx.session.hook("experimental.idle", (event) =>
      idle(event.sessionID, event.background).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("goal continuation failed", { sessionID: event.sessionID, cause }).pipe(
                Effect.andThen(Effect.sync(() => void unjudged.add(event.sessionID))),
              ),
        ),
      ),
    )

    /** What "add that as a goal" points at: what they asked before, or else what was agreed on. */
    const before = Effect.fn("GoalPlugin.before")(function* (sessionID: Session.ID) {
      const waiting = (yield* sessions.inbox(sessionID)).flatMap((item) => (item.type === "user" ? [item.payload.text] : []))
      const said = yield* sessions.messages({ sessionID, order: "desc", limit: 100 })
      const last = yield* sessions.messages({ sessionID, order: "desc", limit: 1, type: "user" })
      const texts = [...waiting.reverse(), ...last.flatMap((x) => (x.type === "user" ? [x.text] : []))]
      const asked = texts[0]?.trim()
      if (asked && asked.split(/\s+/).length > 3) return asked
      const answer = said
        .find((x) => x.type === "assistant" && x.content.some((part) => part.type === "text" && part.text.trim()))
      if (answer?.type !== "assistant") return asked
      const text = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim()
      return `Finish what was agreed on last in this chat:\n${truncate(text, 1_000)}`
    })

    /** Someone who carries on with "the goal" when none is saved means what they asked for in this chat. */
    const unfinished = Effect.fn("GoalPlugin.unfinished")(function* (sessionID: Session.ID, text: string) {
      // Only their own messages: a long job has hundreds of the AI's between two of them.
      const said = yield* sessions.messages({ sessionID, order: "desc", limit: 40, type: "user" })
      const texts = said.flatMap((x) => (x.type === "user" ? [x.text.trim()] : []))
      // What they asked before their latest goal belongs to older work.
      const start = texts.findIndex((x) => GoalSpoken.objective(x)?.earlier === false)
      const asked = texts
        .slice(0, start === -1 ? undefined : start + 1)
        .filter((x) => GoalSpoken.objective(x) || (x.split(/\s+/).length > 4 && !GoalSpoken.continues(x)))
        .slice(0, 12)
        .reverse()
      if (asked.length === 0) return text.trim()
      return [
        "Finish everything the user asked for in this chat that isn't finished yet. First check which of it is already done. Their requests, oldest first:",
        ...asked.map((x) => `- ${truncate(GoalSpoken.objective(x)?.words || x, 250)}`),
        `Now they wrote: ${truncate(text, 250)}`,
      ].join("\n")
    })

    // A goal is often set in plain words, and one that paused by itself (an error, a question for the user) would
    // otherwise stay asleep while only the new message is done.
    yield* ctx.session.hook("prompt", (event) =>
      Effect.gen(function* () {
        const sessionID = event.sessionID
        if (event.metadata?.source === "goal") return
        const spoken = GoalSpoken.objective(event.prompt.text)
        const goal = yield* read(sessionID)
        // Someone naming a new goal may also write "work on this goal", which isn't about an older one.
        const carriesOn = spoken === undefined && GoalSpoken.continues(event.prompt.text)
        if (spoken === undefined && !carriesOn && goal?.status !== "paused") return
        if ((yield* ctx.session.get({ sessionID })).parentID) return
        // A new goal takes the place of one that no longer runs, unless they say it comes on top.
        const isReplaced = spoken !== undefined && !spoken.adds && goal?.status === "paused"
        const isOpen = goal !== undefined && goal.status !== "complete" && !isReplaced
        const words =
          carriesOn && !isOpen
            ? yield* unfinished(sessionID, event.prompt.text)
            : spoken?.earlier
              ? [yield* before(sessionID), spoken.words].filter(Boolean).join("\n")
              : spoken?.words
        if (isOpen) {
          const added = words ? missing(goal.objective, [words]) : []
          if (!words && !carriesOn && isStopped(goal)) return
          if (goal.status === "active" && added.length === 0) return
          return yield* write(sessionID, {
            id: goal.id,
            objective: extend(goal.objective, added),
            ...standing(goal),
            status: "active",
            rounds: goal.status === "active" ? goal.rounds : 1,
            maxRounds: goal.maxRounds,
            boot: boot(),
            updatedAt: yield* updatedAt(goal),
          })
        }
        // The message itself starts the goal, so taking it back takes the goal back. Sending it again changes nothing.
        if (!words || goal?.id === event.messageID) return
        event.metadata = { ...event.metadata, source: "goal", goalID: event.messageID }
        const now = yield* Clock.currentTimeMillis
        yield* write(sessionID, {
          id: event.messageID,
          objective: words.slice(0, MAX_OBJECTIVE),
          status: "active",
          rounds: 0,
          maxRounds: MAX_ROUNDS,
          boot: boot(),
          createdAt: now,
          updatedAt: now,
        })
      }).pipe(
        (effect) => (event.metadata?.source === "goal" ? Effect.void : locks.withLock(event.sessionID)(effect)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("failed to read a goal from a message", { sessionID: event.sessionID, cause }),
        ),
      ),
    )

    // Models tend to take the newest message as the whole job. Told right before it, they keep the goal in view too.
    // Without a goal, `StepsPlugin` does the same for the open steps.
    const noted = new Map<Session.ID, string>()
    yield* ctx.session.hook("experimental.step", (event) =>
      Effect.gen(function* () {
        const sessionID = event.sessionID
        const next = yield* SessionInbox.boundary(database.db, sessionID, event.first ? "input" : "steer")
        const items = next._tag === "Promote" ? next.items.filter((item) => item.type === "user") : []
        const last = items.at(-1)
        if (!last || noted.get(sessionID) === last.id) return
        if ((yield* ctx.session.get({ sessionID })).parentID) return
        const goal = yield* snapshot(sessionID)
        const isNew = goal && items.some((item) => item.id === goal.id)
        const text =
          goal?.status === "active"
            ? render(isNew ? KICKOFF : ADDITION, {
                objective: escape(isNew ? goal.objective : truncate(goal.objective, 400)),
              })
            : event.first && goal?.status === "paused" && isStopped(goal)
              ? render(STOPPED, { objective: objectiveBlock(goal.objective) })
              : undefined
        noted.set(sessionID, last.id)
        if (!text) return
        event.messages.push({
          text,
          // Timelines show that their words became a goal.
          ...(isNew && { description: `Goal: ${truncate(goal.objective, 120)}` }),
          metadata: { source: "goal", note: true },
        })
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to keep earlier work in view", { cause }))),
    )

    // The runner records step messages before promoting input, and repeats the hook after in-step compaction.
    // A durable reminder keeps the same prefix for subsequent steps, generates and compactions.
    yield* ctx.session.hook("experimental.step", (event) =>
      Effect.gen(function* () {
        const sessionID = event.sessionID
        const goal = yield* snapshot(sessionID)
        if (goal?.status !== "active") return
        const checkpoint = yield* SessionHistory.compactionBeforeStep(database.db, sessionID)
        if (!checkpoint || (yield* pending(sessionID, goal.id))) return

        const messages = yield* context.replay(sessionID, checkpoint)
        if (!messages) return
        const objective = objectiveBlock(goal.objective)
        if (messages.some((message) => message.role === "user" && Message.text(message).includes(objective))) return
        if (!(yield* round(sessionID, goal.id)).found || !sameRevision(yield* snapshot(sessionID), goal)) return
        event.messages.push({
          text: render(REMINDER, { objective: escape(goal.objective) }),
          metadata: { source: "goal", goalID: goal.id, reminder: true },
        })
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to remind the model of the goal", { cause }))),
    )

    // An active goal only sits idle while it waits: on background work, whose notice wakes the Session, or for the AI
    // service to come back. If nothing has run in the Session or below it by then (a hung subagent, a shell that never
    // exits, a missed wake), the goal goes on by itself.
    const timers = yield* FiberMap.make<string>()
    const after = <E>(sessionID: Session.ID, wait: Duration.Duration, next: (goal: State) => Effect.Effect<void, E>) =>
      FiberMap.run(
        timers,
        sessionID,
        Clock.currentTimeMillis.pipe(
          // By the wall clock, so a computer that slept goes on soon after it wakes.
          Effect.flatMap((now) => SessionRunnerRetry.sleepUntil(now + Duration.toMillis(wait))),
          Effect.andThen(snapshot(sessionID)),
          Effect.flatMap((goal) => (goal?.status === "active" ? next(goal) : Effect.void)),
          Effect.catchCause((cause) => Effect.logWarning("failed to go on with a goal", { sessionID, cause })),
        ),
      ).pipe(Effect.asVoid)

    // Failures in a row since the AI last answered. Only counts, so a restart merely starts them over.
    const failures = new Map<Session.ID, number>()

    /** What an active goal does once its Session has stopped. */
    const rest = Effect.fn("GoalPlugin.rest")(function* (
      sessionID: Session.ID,
      end: Pick<SessionMessage.Idle, "outcome" | "error">,
      pause = WAITED,
    ) {
      const goal = yield* snapshot(sessionID)
      if (goal?.status !== "active") return
      if (end.outcome === "interrupted")
        return yield* settle(sessionID, goal, "paused", STOPPED_BY_USER, { stopped: true })
      if (end.outcome === "succeeded") {
        const next = unjudged.delete(sessionID) ? UNJUDGED : pause
        return yield* after(sessionID, next.wait, (goal) => carryOn(sessionID, goal, next.reason, next.news))
      }
      const tries = (failures.get(sessionID) ?? 0) + 1
      if (!end.error || !PASSING.has(end.error.type) || tries > MAX_RETRIES) {
        failures.delete(sessionID)
        const reason = end.error ? SessionTrouble.words(end.error) : "Something went wrong."
        return yield* settle(sessionID, goal, "paused", reason)
      }
      failures.set(sessionID, tries)
      const wait = Duration.max(
        Duration.minutes(RETRY_MINUTES[Math.min(tries, RETRY_MINUTES.length) - 1] ?? 30),
        Duration.millis(end.error.retryAfterMs ?? 0),
      )
      const now = yield* Clock.currentTimeMillis
      yield* replace(sessionID, goal, { ...goal, retryAt: now + Duration.toMillis(wait) })
      // The interrupted work is all in the history, so it continues without another message.
      yield* after(sessionID, wait, () => sessions.resume(sessionID))
    })

    // A subagent's executions carry its own Session ID, so a step anywhere below a waiting goal restarts its timer.
    // Otherwise the goal would go on without a healthy subagent that works past WAIT_LIMIT.
    const touch = Effect.fn("GoalPlugin.touch")(function* (sessionID: Session.ID) {
      if ((yield* FiberMap.size(timers)) === 0) return
      let current = (yield* ctx.session.get({ sessionID })).parentID
      while (current !== undefined) {
        if ((yield* FiberMap.has(timers, current)) && !failures.has(current))
          return yield* rest(current, { outcome: "succeeded" })
        current = (yield* ctx.session.get({ sessionID: current })).parentID
      }
    })

    const started = Effect.fn("GoalPlugin.started")(function* (sessionID: Session.ID) {
      yield* FiberMap.remove(timers, sessionID)
      const goal = yield* snapshot(sessionID)
      if (goal?.retryAt === undefined) return
      const { retryAt: _, ...next } = goal
      yield* replace(sessionID, goal, next)
    })

    yield* ctx.event
      .subscribe({
        types: [
          "session.execution.started",
          "session.execution.succeeded",
          "session.execution.interrupted",
          "session.execution.failed",
          "session.step.started",
          "session.step.ended",
          "session.inbox.cancelled",
          "session.revert.committed",
          "session.deleted",
        ],
      })
      .pipe(
        Stream.runForEach((event) => {
          const sessionID = event.data.sessionID
          if (event.type === "session.deleted") noted.delete(sessionID)
          if (event.type === "session.deleted")
            return FiberMap.remove(timers, sessionID).pipe(Effect.andThen(ctx.storage.remove(PREFIX + sessionID)))
          if (event.type === "session.revert.committed" || event.type === "session.inbox.cancelled")
            return Effect.gen(function* () {
              const goal = yield* snapshot(sessionID)
              if (!goal || (yield* pending(sessionID, goal.id))) return
              // Cancelling a continuation or reverting only later work leaves the kickoff in history.
              if ((yield* round(sessionID, goal.id)).found) return
              if (yield* replace(sessionID, goal, undefined)) yield* FiberMap.remove(timers, sessionID)
            }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to reconcile goal", { sessionID, cause })))
          if (event.type === "session.step.ended") failures.delete(sessionID)
          if (event.type === "session.step.started" || event.type === "session.step.ended")
            return touch(sessionID).pipe(
              Effect.catchCause((cause) => Effect.logWarning("failed to note goal activity", { sessionID, cause })),
            )
          if (event.type === "session.execution.started")
            return started(sessionID).pipe(
              Effect.catchCause((cause) => Effect.logWarning("failed to note a goal's start", { sessionID, cause })),
            )
          // Shutdown keeps the goal active, and the next process goes on with it.
          if (event.type === "session.execution.interrupted" && event.data.reason !== "user") return Effect.void
          const end: Parameters<typeof rest>[1] =
            event.type === "session.execution.failed"
              ? { outcome: "failed", error: event.data.error }
              : { outcome: event.type === "session.execution.succeeded" ? "succeeded" : "interrupted" }
          return rest(sessionID, end).pipe(
            Effect.catchCause((cause) => Effect.logWarning("failed to settle a goal", { sessionID, cause })),
          )
        }),
        Effect.forkScoped({ startImmediately: true }),
      )

    // An update or a restart must not end a goal. The startup sweep resumes the Sessions that were running and wakes
    // those whose background work has news. A goal still idle after that goes on by itself. Goals of Sessions deleted
    // while no instance listened are dropped. This assumes one server process per database: a second one would go on
    // with goals that wait in the first.
    yield* Effect.gen(function* () {
      const stored = yield* KV.scanAll(ctx.storage, PREFIX, 100)
      const resuming = stored.length === 0 ? [] : yield* store.listSuspended()
      yield* Effect.forEach(
        stored,
        (entry) =>
          Effect.gen(function* () {
            const session = yield* ctx.session
              .get({ sessionID: Session.ID.make(entry.key.slice(PREFIX.length)) })
              .pipe(Effect.option)
            if (Option.isNone(session)) return yield* ctx.storage.remove(entry.key)
            const goal = Option.getOrUndefined(decodeState(entry.value))
            if (goal?.status !== "active" || goal.boot === boot()) return
            const sessionID = session.value.id
            const { retryAt: _, ...kept } = goal
            // Same revision, so a review under way still counts.
            const next = { ...kept, maxRounds: Math.max(goal.maxRounds, MAX_ROUNDS), boot: boot() }
            if (!(yield* replace(sessionID, goal, next)) || resuming.includes(sessionID)) return
            const last = (yield* sessions.messages({ sessionID, order: "desc", limit: 1, type: "idle" }))[0]
            yield* rest(sessionID, last?.type === "idle" ? last : { outcome: "succeeded" }, RESTARTED)
          }),
        { discard: true },
      )
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("failed to go on with goals of an earlier process", { cause })),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* ctx.command.transform((editor) => {
      editor.add({
        name: "goal",
        description: "keep working until an objective is met [pause|resume|clear]",
        execute: (input) =>
          Effect.gen(function* () {
            const text = GoalSpoken.work(unquote(input.prompt.text.trim()))
            const control = text.toLowerCase()
            const goal = yield* read(input.sessionID)
            if (text === "") return yield* Effect.fail(new Error(goal ? `${describe(goal)}\n${USAGE}` : USAGE))

            if (control === "pause") {
              if (goal?.status !== "active") return yield* Effect.fail(new Error("No active goal to pause."))
              // The user's command wins over the loop, so it writes without the loop's guard.
              return yield* write(input.sessionID, {
                ...goal,
                status: "paused",
                reason: PAUSED_BY_USER,
                stopped: true,
                updatedAt: yield* updatedAt(goal),
              })
            }
            if (control === "resume") {
              if (goal?.status !== "paused") return yield* Effect.fail(new Error("No paused goal to resume."))
              const resumed: State = {
                id: goal.id,
                objective: goal.objective,
                ...standing(goal),
                status: "active",
                // The resume continuation is the first round of the new budget.
                rounds: 1,
                maxRounds: goal.maxRounds,
                boot: boot(),
                updatedAt: yield* updatedAt(goal),
              }
              yield* ctx.session.synthetic({
                delivery: input.delivery,
                sessionID: input.sessionID,
                text: continuation(resumed, [
                  "The user resumed the goal.",
                  goal.previous && goal.previous !== goal.objective ? edited(goal.previous) : undefined,
                ]),
                metadata: { source: "goal", goalID: resumed.id },
              })
              return yield* write(input.sessionID, resumed)
            }
            if (control === "clear") {
              if (!goal) return yield* Effect.fail(new Error("No goal is set."))
              return yield* write(input.sessionID, undefined)
            }

            if (text.length > MAX_OBJECTIVE)
              return yield* Effect.fail(
                new Error(`A goal objective is limited to ${MAX_OBJECTIVE} characters (got ${text.length}).`),
              )
            const now = yield* Clock.currentTimeMillis
            const created: State = {
              id: crypto.randomUUID(),
              objective: text,
              status: "active",
              rounds: 0,
              maxRounds: MAX_ROUNDS,
              boot: boot(),
              createdAt: now,
              updatedAt: now,
            }
            const session = yield* ctx.session.get({ sessionID: input.sessionID })
            // Titles come from the first user message, and a notice kickoff is not one, so name the Session here.
            if (
              isExactRootFallback({
                title: session.title,
                time: { created: DateTime.toEpochMillis(session.time.created) },
              })
            )
              yield* ctx.session.update({ sessionID: input.sessionID, title: truncate(text, 60) })
            const kickoff = render(KICKOFF, { objective: escape(text) })
            const metadata = { source: "goal", goalID: created.id }
            const attached = [input.prompt.files, input.prompt.agents, input.prompt.skills].some(
              (items) => items !== undefined && items.length > 0,
            )
            // Timelines show a described synthetic message as one notice row instead of the whole kickoff. Only a
            // prompt can carry attachments, so those still go through as the user's message.
            const message = { sessionID: input.sessionID, text: kickoff, metadata, delivery: input.delivery }
            yield* attached
              ? ctx.session.prompt({ ...input.prompt, ...message })
              : ctx.session.synthetic({ ...message, description: `Goal: ${truncate(text, 120)}` })
            yield* write(input.sessionID, created)
          }).pipe(locks.withLock(input.sessionID), Effect.asVoid),
      })
    })
  }),
})

// Keep the stored revision increasing even when pause and resume happen in the same millisecond.
function updatedAt(goal: State) {
  return Clock.currentTimeMillis.pipe(Effect.map((now) => Math.max(now, goal.updatedAt + 1)))
}

function sameRevision(current: State | undefined, expected: State) {
  return current?.id === expected.id && current.status === expected.status && current.updatedAt === expected.updatedAt
}

/** Goals saved by an earlier version only say it in their reason. */
function isStopped(goal: State) {
  return goal.stopped === true || goal.reason === STOPPED_BY_USER || goal.reason === PAUSED_BY_USER
}

function missing(objective: string, requests: ReadonlyArray<string>) {
  const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ")
  const known = normalize(objective)
  return [...new Set(requests.map((x) => x.trim()))].filter((x) => x !== "" && !known.includes(normalize(x)))
}

/** The goal with later requests under it, as plain text, so every client shows them and the user can edit them. */
function extend(objective: string, requests: ReadonlyArray<string>) {
  return requests.reduce((text, request) => {
    const line = `${text.includes("\n\nAlso:\n- ") ? "\n- " : "\n\nAlso:\n- "}${truncate(request, 500)}`
    return text.length + line.length > MAX_OBJECTIVE ? text : text + line
  }, objective)
}

/** What the reviewer said is done and left. A verdict without them keeps the lists of the round before. */
function parts(verdict: Verdict): Partial<Pick<State, "finished" | "left">> {
  const tidy = (items: ReadonlyArray<string>) =>
    items.flatMap((item) => (item.trim() ? [truncate(item.trim(), 140)] : [])).slice(0, 6)
  return {
    ...(verdict.finished && { finished: tidy(verdict.finished) }),
    ...(verdict.left && { left: tidy(verdict.left) }),
  }
}

const standing = (goal: State): Pick<State, "finished" | "left" | "createdAt"> => ({
  ...(goal.createdAt && { createdAt: goal.createdAt }),
  ...(goal.finished && { finished: goal.finished }),
  ...(goal.left && { left: goal.left }),
})

function listed(title: string, items: ReadonlyArray<string> | undefined) {
  return items?.length ? `${title}:\n${items.map((item) => `- ${item}`).join("\n")}` : undefined
}

/**
 * What the timeline says between two rounds, for someone who follows the goal without reading code. The app shows its
 * lines as a list, with a mark in front of each item.
 */
function report(goal: State, next?: string) {
  const list = (title: string, mark: string, items: ReadonlyArray<string>) => {
    if (items.length === 0) return []
    // The most important come first. The goal's panel has them all. One more takes no more room than saying so.
    const shown = items.length > SHOWN_PARTS + 1 ? SHOWN_PARTS : items.length
    return [
      title,
      ...items.slice(0, shown).map((item) => `${mark} ${item.replace(/\.$/, "")}`),
      ...(items.length > shown ? [`${mark} and ${items.length - shown} more`] : []),
    ]
  }
  return [
    ...list("Done so far", "✓", goal.finished ?? []),
    ...list("Still to do", "○", goal.left?.length ? goal.left : next ? [truncate(next, 200)] : []),
    "Carrying on.",
  ].join("\n")
}

// Share the excerpt budget so a long follow-up cannot push out a short stop or a later reversal.
function excerpts(texts: string[]) {
  if (!texts.length) return
  const side = Math.max(1, Math.floor(2000 / texts.length))
  return texts.map((text) => (text.length > side * 2 ? `${text.slice(0, side)}…${text.slice(-side)}` : text))
}

function continuation(goal: State, feedback: ReadonlyArray<string | undefined>) {
  return render(CONTINUATION, {
    objective: escape(goal.objective),
    feedback: feedback.filter(Boolean).join("\n"),
  })
}

/** What the model hears when a goal is reworded partway, so it builds on its work instead of starting over. */
function edited(previous: string, isMet = false) {
  return `The user edited the goal ${isMet ? "after it was met" : "while you were working on it"}. The objective above is the new version. Before, it was:

<untrusted_objective>
${escape(previous)}
</untrusted_objective>

Everything you did so far still counts. Do not start over:
- First compare the two versions with the work in this session and the current files. Tell the user in a few short lines what is already done, what the edit changes, and what is left. Update the task list if you have one.
- Keep finished work that still fits. Change or undo only what the new version no longer wants, and only if this session made it.
- Then carry on with what is left.`
}

// Every goal prompt wraps the objective the same way, so this marks the objective as visible to the model.
function objectiveBlock(objective: string) {
  return `<untrusted_objective>\n${escape(objective)}\n</untrusted_objective>`
}

function sameReason(previous: string | undefined, next: string) {
  const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ")
  return previous !== undefined && normalize(previous) === normalize(next)
}

function describe(goal: State) {
  const status = goal.status === "active" ? "Goal active" : goal.status === "paused" ? "Goal paused" : "Goal achieved"
  return [`${status}: ${goal.objective}`, goal.reason].filter(Boolean).join("\n")
}

// Reviewers sometimes wrap the JSON in a code fence or add a sentence around it.
function parseVerdict(text: string): Verdict | undefined {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end < start) return undefined
  return Option.getOrUndefined(decodeVerdict(text.slice(start, end + 1)))
}

// `/goal "Ship the release"` and `/goal Ship the release` set the same objective.
function unquote(text: string) {
  const quoted = /^(["'“‘])([\s\S]*)(["'”’])$/.exec(text)
  if (!quoted) return text
  const pairs: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’" }
  return pairs[quoted[1] ?? ""] === quoted[3] ? (quoted[2] ?? "").trim() : text
}

// One pass, so an objective that contains a placeholder is not expanded again.
function render(template: string, values: Record<string, string>) {
  return template.replace(/\$\{(\w+)\}/g, (match, key: string) => values[key] ?? match)
}

function truncate(text: string, length: number) {
  const line = text.replace(/\s+/g, " ")
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}
