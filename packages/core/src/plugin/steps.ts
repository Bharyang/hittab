export * as StepsPlugin from "./steps.js"

import { define } from "@hittab/plugin/effect/plugin"
import { Agent } from "@hittab/schema/agent"
import { Goal } from "@hittab/schema/goal"
import { Cause, Clock, Effect, Option, Schema } from "effect"
import { Database } from "../database/database.js"
import { Session } from "../session.js"
import { SessionHistory } from "../session/history.js"
import { SessionInbox } from "../session/inbox.js"
import type { SessionMessage } from "../session/message.js"
import { TodoTool } from "../tool/plugin/todo.js"
import { normalizeContent } from "../tool/runtime.js"
import { isMaintenanceSession } from "./home-memory.js"
import DROPPED from "./steps/dropped.txt"
import { jargon } from "./steps/jargon.js"
import JOINED from "./steps/joined.txt"
import MISSING from "./steps/missing.txt"
import OPEN from "./steps/open.txt"
import QUIET from "./steps/quiet.txt"
import SHORTENED from "./steps/shortened.txt"
import STOPPED from "./steps/stopped.txt"
import UNCHANGED from "./steps/unchanged.txt"
import UNCLEAR from "./steps/unclear.txt"
import WORDING from "./steps/wording.txt"

/** Model steps a request may take before its list is due, and before a list that didn't change is looked at. */
const DUE = 3
const STALE = 6
/** The gap grows, so long work isn't interrupted by the same note over and over. */
const GROWTH = 3
/** How often one request is sent back to steps it left open. */
const MAX_RETURNS = 3
/** Model steps in a row without a word to the user before the AI is asked for one, and how often it is asked in vain. */
const QUIET_STEPS = 4
const MAX_ASKS = 3
/** The same for someone who just wrote and waits for an answer. */
const ANSWER_STEPS = 2
/** Insider words that make what the AI wrote hard to follow. A single one can also be a word of the user's own trade. */
const MANY_WORDS = 2
/**
 * Model steps before an AI that was told so can be told again. The gap never grows: an AI keeps to it for a few messages,
 * then slips back into the way most of the chat reads, however long the work goes on.
 */
const WORDING_STEPS = 3
const SHOWN_WORDS = 8
/** How far back the user's own words count. */
const RECENT = 50
const PAGE = 20
const MAX_PAGES = 15

const plan = Agent.ID.make("plan")
const decodeTodos = Schema.decodeUnknownOption(TodoTool.Input)
const decodeDescribed = Schema.decodeUnknownOption(Schema.Struct({ description: Schema.String }))

interface Watch {
  readonly since: number
  /** Model steps since the list last changed, or else since the request began. */
  steps: number
  /** The count of `steps` at which to look at the list. */
  look: number
  /** Whether the AI can write a list at all. */
  equipped: boolean
  /** Whether its list has open steps, which a shortened chat would lose. */
  open: boolean
  /** The user's last message, the steps still open when it came, and those the AI's next list left out. */
  message?: SessionMessage.ID
  kept: ReadonlyArray<TodoTool.Info>
  dropped: ReadonlyArray<TodoTool.Info>
  shortened?: SessionMessage.ID
  returned?: string
  returns: number
  /** Model steps in a row that told the user nothing, and how often the AI was asked for a word since its last one. */
  quiet: number
  asks: number
  /** Model steps until the AI's words are looked at again. */
  wording: number
}

/** What had become of the work when the user wrote again. */
const WHY = {
  working: "The user sent the next message while you were working on what they asked before.",
  failed: "Your work broke off with an error before it was finished, then the user sent the next message.",
  succeeded: "You ended your turn with steps still open, then the user sent the next message.",
}

/**
 * People follow the work by the AI's messages and its step list, so both have to keep up with it. The AI is told when it
 * hasn't said a word for long, when it works without a list, when the list hasn't changed for long, and when it stops
 * with steps still open. Models also tend to take the newest message as the whole job, so right before one that comes
 * while earlier work is open, the AI is told what that work is and that it goes on. And they go on writing the way a chat
 * has read so far, whatever their instructions say, so the AI is also told when the user can't follow its words.
 */
export const Plugin = define({
  id: "hittab.steps",
  effect: Effect.fn("StepsPlugin")(function* (ctx) {
    const database = yield* Database.Service
    const sessions = yield* Session.Service
    // Only counts, so a restart merely starts them over.
    const watched = new Map<Session.ID, Watch>()

    // A subagent reports to its chat instead of the user, and maintenance isn't the user's work.
    const own = Effect.fn("StepsPlugin.own")(function* (sessionID: Session.ID) {
      const session = yield* ctx.session.get({ sessionID })
      return session.parentID || isMaintenanceSession(session.metadata) ? undefined : session
    })

    const goalOf = (sessionID: Session.ID) =>
      ctx
        .rpc(Goal.Definition)
        .get({ sessionID })
        .pipe(Effect.orElseSucceed(() => null))

    /**
     * The list of the request being worked on, which began with the first message after the chat was idle, and how the
     * chat went idle if it did so last.
     */
    const current = Effect.fn("StepsPlugin.current")(function* (sessionID: Session.ID) {
      let said: string | undefined
      let ended: SessionMessage.Idle["outcome"] | undefined
      let asked = false
      let cursor: SessionMessage.ID | undefined
      for (let page = 0; page < MAX_PAGES; page++) {
        const messages = yield* sessions.messages({
          sessionID,
          order: "desc",
          limit: PAGE,
          cursor: cursor ? { id: cursor, direction: "next" } : undefined,
        })
        for (const message of messages) {
          if (message.type === "user") asked = true
          if (message.type === "idle") {
            // Work that broke off with an error goes on with the next message.
            if (asked && message.outcome !== "failed") return { said, ended, todos: [] }
            if (!asked && said === undefined) ended ??= message.outcome
          }
          if (message.type !== "assistant") continue
          asked = false
          said ??= message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
          const call = message.content.findLast(
            (part) => part.type === "tool" && part.name === TodoTool.name && part.state.status === "completed",
          )
          if (call?.type !== "tool") continue
          return { said, ended, todos: Option.getOrUndefined(decodeTodos(call.state.input))?.todos ?? [] }
        }
        if (messages.length < PAGE) break
        cursor = messages.at(-1)?.id
      }
      return { said, ended, todos: [] }
    })

    /** The user's newest message that the coming step delivers. */
    const arriving = Effect.fn("StepsPlugin.arriving")(function* (sessionID: Session.ID, first: boolean) {
      const next = yield* SessionInbox.boundary(database.db, sessionID, first ? "input" : "steer")
      return next._tag === "Promote" ? next.items.findLast((item) => item.type === "user")?.id : undefined
    })

    /** What the AI has to know about earlier work before a message that comes while it is open. */
    const joining = Effect.fn("StepsPlugin.joining")(function* (sessionID: Session.ID, first: boolean) {
      if (!(yield* own(sessionID))) return
      // A goal tells the AI about itself.
      const goal = yield* goalOf(sessionID)
      if (goal?.status === "active" || (first && goal?.status === "paused")) return
      const { todos, ended } = yield* current(sessionID)
      const open = unfinished(todos)
      const seen =
        todos.length > 0 ? `The user sees these steps:\n${lines(todos)}` : "It has no steps the user can see yet."
      // After Stop only the message tells whether they still want that work.
      if (first && ended === "interrupted") return { text: fill(STOPPED, { steps: seen }), kept: [] }
      if (first && ended !== "failed" && open.length === 0) return
      const why = ended === "failed" || ended === "succeeded" ? WHY[ended] : WHY.working
      return { text: fill(JOINED, { why, steps: seen }), kept: open }
    })

    /** What the user read of the last model step: what it told them, and what its commands are for. */
    const latest = Effect.fn("StepsPlugin.latest")(function* (sessionID: Session.ID) {
      const recent = yield* sessions.messages({ sessionID, order: "desc", limit: 5 })
      const last = recent.find((message) => message.type === "assistant")
      if (last?.type !== "assistant") return
      const told: string[] = []
      const shown: string[] = []
      for (const part of last.content) {
        if (part.type === "text") told.push(part.text)
        if (part.type !== "tool") continue
        shown.push(Option.getOrUndefined(decodeDescribed(part.state.input))?.description ?? "")
        if (part.name !== TodoTool.name || part.state.status !== "completed") continue
        told.push(Option.getOrUndefined(decodeTodos(part.state.input))?.intro ?? "")
      }
      return { told: told.join("\n").trim(), shown: shown.join("\n") }
    })

    /** What the user can't follow in that. Words they use themselves are fine. */
    const unclear = Effect.fn("StepsPlugin.unclear")(function* (sessionID: Session.ID, text: string) {
      const found = jargon(text)
      if (found.length < MANY_WORDS || !(yield* own(sessionID))) return []
      const recent = yield* sessions.messages({ sessionID, order: "desc", limit: RECENT })
      const said = recent.flatMap((message) => (message.type === "user" ? [message.text] : []))
      const theirs = words([...said, (yield* goalOf(sessionID))?.objective ?? ""].join("\n"))
      const strange = found.filter((word) => !words(word).isSubsetOf(theirs))
      if (strange.length < MANY_WORDS) return []
      // "Deploy" goes without saying next to "Deploy #12".
      const within = (word: string, other: string) => word !== other && other.toLowerCase().includes(word.toLowerCase())
      return strange.filter((word) => !strange.some((other) => within(word, other))).slice(0, SHOWN_WORDS)
    })

    const quietly = <E>(what: string, effect: Effect.Effect<void, E>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logWarning(`failed to ${what}`, { cause }),
        ),
      )

    yield* ctx.session.hook("context", (event) =>
      Effect.sync(() => {
        const watch = watched.get(event.sessionID)
        if (watch) watch.equipped = TodoTool.name in event.tools
      }),
    )

    yield* ctx.tool.hook("execute.after", (event) =>
      quietly(
        "look at the AI's steps",
        Effect.gen(function* () {
          const watch = watched.get(event.sessionID)
          if (!watch || event.tool !== TodoTool.name || event.status !== "completed") return
          const todos = Option.getOrUndefined(decodeTodos(event.input))?.todos ?? []
          const open = unfinished(todos).length > 0
          const now = todos.map((todo) => words(todo.content))
          Object.assign(watch, {
            steps: 0,
            look: STALE,
            open,
            kept: [],
            // A step that only grew, to take in what the user just asked for, is still there.
            dropped: watch.kept.filter((todo) => !now.some((step) => words(todo.content).isSubsetOf(step))),
          })
          // Said right with the list, since AIs write the next one the way the last one read.
          const strange = open ? yield* unclear(event.sessionID, todos.map((todo) => todo.content).join("\n")) : []
          if (strange.length === 0) return
          event.result = {
            ...event.result,
            content: [
              ...normalizeContent(event.result.content, event.result.output),
              { type: "text", text: fill(UNCLEAR, { words: quoted(strange) }) },
            ],
          }
        }),
      ),
    )

    yield* ctx.session.hook("experimental.step", (event) =>
      quietly(
        "remind the AI of its steps",
        Effect.gen(function* () {
          const sessionID = event.sessionID
          const before = event.first ? undefined : watched.get(sessionID)
          const watch: Watch = before ?? {
            since: yield* Clock.currentTimeMillis,
            steps: 0,
            look: DUE,
            equipped: false,
            open: false,
            kept: [],
            dropped: [],
            returns: 0,
            quiet: 0,
            asks: 0,
            wording: 0,
          }
          watched.set(sessionID, watch)
          watch.steps++
          const last = yield* latest(sessionID)
          // Neither talking nor saying what it is about to do.
          watch.quiet = before && last?.told === "" ? watch.quiet + 1 : 0
          if (watch.quiet === 0) watch.asks = 0
          const tell = (text: string) => event.messages.push({ text, metadata: { source: "steps" } })

          watch.wording = Math.max(0, watch.wording - 1)
          const read = last ? `${last.told}\n${last.shown}`.trim() : ""
          if (read && watch.wording === 0) {
            const strange = yield* unclear(sessionID, read)
            watch.wording = strange.length > 0 ? WORDING_STEPS : 0
            if (strange.length > 0) tell(fill(WORDING, { words: quoted(strange) }))
          }

          const message = yield* arriving(sessionID, event.first)
          if (message && message !== watch.message) {
            watch.message = message
            const joined = yield* joining(sessionID, event.first)
            if (joined || !event.first) watch.quiet = Math.max(watch.quiet, QUIET_STEPS - ANSWER_STEPS)
            if (joined) {
              // The list is due again, now with the new message in it.
              Object.assign(watch, { steps: 1, look: DUE, open: joined.kept.length > 0, kept: joined.kept })
              return void tell(joined.text)
            }
          }

          if (watch.dropped.length > 0) {
            tell(render(DROPPED, watch.dropped))
            watch.dropped = []
            return
          }

          // A summary keeps the work but not the list's words, and the user still sees those.
          const shortened = watch.open ? yield* SessionHistory.compactionBeforeStep(database.db, sessionID) : undefined
          if (shortened && shortened !== watch.shortened) {
            watch.shortened = shortened
            tell(render(SHORTENED, (yield* current(sessionID)).todos))
            return
          }

          const quiet = watch.quiet >= QUIET_STEPS && watch.asks < MAX_ASKS
          const due = watch.steps >= watch.look && watch.equipped
          if ((!quiet && !due) || !(yield* own(sessionID))) return
          // One note at a time. The list goes first, since its `intro` is a word to the user too.
          if (due) {
            watch.look *= GROWTH
            const { todos } = yield* current(sessionID)
            if (todos.length === 0) return void tell(MISSING.trim())
            if (unfinished(todos).length > 0) return void tell(render(UNCHANGED, todos))
          }
          if (!quiet) return
          watch.quiet = 0
          watch.asks++
          tell(QUIET.trim())
        }),
      ),
    )

    yield* ctx.session.hook("experimental.idle", (event) =>
      quietly(
        "send the AI back to its open steps",
        Effect.gen(function* () {
          const sessionID = event.sessionID
          const watch = watched.get(sessionID)
          if (!watch || watch.returns >= MAX_RETURNS) return
          // A helper, picture, video or script of its own wakes the chat with its result, and this runs again then.
          if (event.background.some((work) => work.kind !== "shell" && work.sessionID === sessionID)) return
          // An active goal looks after its own work, and has just sent the AI on.
          if (yield* SessionInbox.has(database.db, sessionID, "input")) return
          const session = yield* own(sessionID)
          // A plan is for the user to accept, so its steps stay open.
          if (!session || session.agent === plan) return
          const { said, todos } = yield* current(sessionID)
          const open = unfinished(todos)
          const names = open.map((todo) => todo.content).join("\n")
          if (open.length === 0 || names === watch.returned || asks(said ?? "")) return
          const goal = yield* goalOf(sessionID)
          if (goal?.status === "active" || (goal?.status === "paused" && goal.updatedAt >= watch.since)) return
          watch.returned = names
          watch.returns++
          yield* ctx.session.synthetic({
            sessionID,
            text: render(OPEN, todos),
            metadata: { source: "steps" },
            description: `Not ticked off yet: ${open[0]!.content}${open.length > 1 ? `, and ${open.length - 1} more` : ""}. Going back to it.`,
          })
        }),
      ),
    )
  }),
})

const MARKS = { completed: "done", in_progress: "doing now", pending: "open", cancelled: "cancelled" } as const

const fill = (template: string, values: Record<string, string>) =>
  template.trim().replace(/\$\{(\w+)\}/g, (_, name: string) => values[name] ?? "")

const quoted = (found: ReadonlyArray<string>) => found.map((word) => JSON.stringify(word)).join(", ")

const lines = (todos: ReadonlyArray<TodoTool.Info>) =>
  todos.map((todo) => `- [${MARKS[todo.status]}] ${escape(todo.content)}`).join("\n")

const render = (template: string, todos: ReadonlyArray<TodoTool.Info>) => fill(template, { steps: lines(todos) })

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" })

/** A step's words without case and punctuation, which AIs change when they repeat a list. */
const words = (content: string) =>
  new Set(
    Array.from(segmenter.segment(content.toLowerCase())).flatMap((part) => (part.isWordLike ? [part.segment] : [])),
  )

const unfinished = (todos: ReadonlyArray<TodoTool.Info>) =>
  todos.filter((todo) => todo.status === "pending" || todo.status === "in_progress")

/** Whether a reply ends with a question, perhaps followed by the answers to choose from. */
export const asks = (said: string) => /[?？؟]["'”’)\]*_ ]*$/m.test(said.trimEnd().slice(-600))

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
