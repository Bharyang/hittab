export * as TelegramChat from "./chat.js"

import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { DateTime, Effect, Option, Schedule, Schema, type Scope, Stream } from "effect"
import type { FileDiff } from "@hittab/schema/file-diff"
import { Form } from "@hittab/schema/form"
import { Goal } from "@hittab/schema/goal"
import { Permission as PermissionEvent } from "@hittab/schema/permission"
import { AbsolutePath } from "@hittab/schema/schema"
import { SessionEvent } from "@hittab/schema/session-event"
import { TuiEvent } from "@hittab/schema/tui-event"
import type { HttpClient } from "effect/http"
import type { App } from "../app.js"
import type { Bus } from "../bus.js"
import { Form as Forms } from "../form.js"
import type { Instance } from "../instance/service.js"
import type { Job } from "../job.js"
import { Location } from "../location.js"
import type { LocationServiceMap } from "../location-service-map.js"
import { Model } from "../model.js"
import { Permission } from "../permission.js"
import type { Project } from "../project.js"
import { Rpc } from "../rpc.js"
import { Session } from "../session.js"
import { SessionBackground } from "../session/background.js"
import { SessionMessage } from "../session/message.js"
import { SessionTrouble } from "../session/trouble.js"
import { TelegramFormat } from "./format.js"
import { TelegramLive } from "./live.js"
import type { TelegramRelay } from "./relay.js"
import { TelegramUpdate } from "./update.js"

/** What is remembered about the person's chat with the bot. */
export const Link = Schema.Struct({
  device: Schema.String,
  person: Schema.String,
  /** The last message that was fetched. */
  after: Schema.Number,
  /** The chat that new messages go to. Without one, the next message starts a chat. Others write only when they need an answer. */
  session: Session.ID.pipe(Schema.optionalKey),
  /** Where the next chat starts, when the person chose. */
  directory: AbsolutePath.pipe(Schema.optionalKey),
  /** The model they chose here. */
  model: Model.Ref.pipe(Schema.optionalKey),
  /** Pictures of the work are sent unless they turned them off. */
  pictures: Schema.Boolean.pipe(Schema.optionalKey),
  /** The newest version of HitTab they were told about. */
  told: Schema.String.pipe(Schema.optionalKey),
  /** The version that ran when they asked for a newer one. */
  updatedFrom: Schema.String.pipe(Schema.optionalKey),
})
export type Link = typeof Link.Type

export interface Deps {
  readonly app: App.Info
  readonly http: HttpClient.HttpClient
  readonly bus: Bus.Interface
  readonly sessions: Session.Interface
  readonly instances: Instance.Interface
  readonly locations: LocationServiceMap.Interface
  readonly projects: Project.Interface
  readonly jobs: Job.Interface
  readonly relay: TelegramRelay.Relay
  readonly scope: Scope.Scope
  readonly link: Effect.Effect<Link | undefined>
  readonly save: (change: (link: Link) => Link) => Effect.Effect<void>
  /** The person disconnected. */
  readonly gone: Effect.Effect<void>
}

type Button = { readonly text: string; readonly data: string } | { readonly text: string; readonly url: string }
type Asking = { readonly sessionID: Session.ID; readonly text: string; message?: number }
/** The models a list of buttons stood for, and the chat it was opened for. */
type Choice = {
  readonly models: readonly { readonly ref: Model.Ref; readonly name: string }[]
  readonly text: string
  readonly sessionID?: Session.ID
  /** The chat stopped with a problem, so another model carries on right away. */
  readonly carriesOn: boolean
}
type Picture = { readonly bytes: Uint8Array; readonly mime: string }
/** The one picture a turn keeps up to date. Every screenshot on its own would bury the chat. */
type Showing = { next?: Picture; last?: string; message?: number; at: number }
type Asked = {
  readonly form: Form.Info
  readonly sessionID: Session.ID
  readonly answer: Record<string, Form.Value>
  readonly picked: Set<number>
  /** The name of the chat, when it isn't the one they are in. */
  readonly other?: string
  index: number
  message?: number
}

/** A shorter wait for the AI than this isn't worth a message, unless it keeps happening. */
const STUCK = 30_000
const STUCK_TRIES = 4
/** Someone at the computer answers there first. */
const HEAD_START = "10 seconds"
/** The app downloads the new version first. When it isn't open, nobody hears the request. */
const UPDATE_TAKES = "10 minutes"
const REMEMBERED = 500
const LISTED = 8
const MODELS = 12
/** A picture changes at most this often. */
const PICTURE_EVERY = 8_000
const PICTURE_MOST = 10_000_000
const PICTURES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
}
const PICTURE_TYPES = new Set(Object.values(PICTURES))
const FALLBACK = "Something went wrong with that. Try again, or look at HitTab on your computer."
const decodeEdited = Schema.decodeUnknownOption(Schema.Struct({ problem: Schema.String.pipe(Schema.optionalKey) }))
const decodeGoal = Schema.decodeUnknownOption(Schema.NullOr(Goal.State))
const decodeSession = Schema.decodeUnknownOption(Session.ID)
const MODES = [
  ["ask", "Ask me first", "It asks before it changes files, runs commands or uses the internet."],
  ["careful", "Only what could do harm", "It asks before it deletes, publishes or changes your computer."],
  ["full", "Never ask", "It does everything without asking. Use this only for projects you have a copy of."],
] as const

export const make = (deps: Deps) => {
  const { sessions, relay } = deps
  /** Which chat a message in Telegram belongs to, so that a reply goes there. */
  const origin = new Map<number, Session.ID>()
  const asking = new Map<string, Asking>()
  const asked = new Map<string, Asked>()
  /** Messages that tell what a chat is doing, removed once there is an answer. */
  const working = new Map<Session.ID, TelegramLive.State>()
  /** What a list of changed files stood for. */
  const changes = new Map<string, readonly FileDiff.Info[]>()
  const choices = new Map<string, Choice>()
  /** Chats whose AI isn't answering, which they were told once. */
  const stuck = new Set<Session.ID>()
  /** The chats whose goal waits for the AI service and tries again by itself. The person was told once. */
  const retrying = new Set<Session.ID>()
  const showing = new Map<Session.ID, Showing>()
  const started = new Map<Session.ID, number>()
  /** The latest script that said what it is for, which tells more than each thing it does. */
  const named = new Map<Session.ID, string>()
  const stepped = new Set<Session.ID>()
  /** Refusing an action ends the turn, which would leave a message sent at that moment unread. */
  const refused = new Set<Session.ID>()
  // What the last list of buttons stood for. Button data is too short to hold a folder.
  let folders: AbsolutePath[] = []
  let wantsGoal = false
  /** The chat whose goal the next message rewords. */
  let editsGoal: Session.ID | undefined
  /** The newest message in Telegram that doesn't tell what a chat is doing. */
  let newest = 0
  let forms = 0
  let lists = 0
  let updates = 0

  const post = Effect.fnUntraced(function* (method: string, body: object) {
    const link = yield* deps.link
    if (!link) return undefined
    return yield* relay.send(link.device, method, body).pipe(
      Effect.catchTag("TelegramRelay.GoneError", () => deps.gone.pipe(Effect.as(undefined))),
      Effect.catchTag("TelegramRelay.UnavailableError", (error) =>
        Effect.logWarning("Telegram message not sent", { message: error.message }).pipe(Effect.as(undefined)),
      ),
    )
  })

  const keyboard = (rows: ReadonlyArray<ReadonlyArray<Button>> | undefined) =>
    rows && {
      reply_markup: {
        inline_keyboard: rows.map((row) =>
          row.map((x) => ("url" in x ? { text: x.text, url: x.url } : { text: x.text, callback_data: x.data })),
        ),
      },
    }

  const remember = (message: number | undefined, sessionID: Session.ID | undefined) => {
    if (message === undefined || !sessionID) return
    origin.set(message, sessionID)
    const oldest = origin.size > REMEMBERED ? origin.keys().next().value : undefined
    if (oldest !== undefined) origin.delete(oldest)
  }

  type Extra = { readonly buttons?: Button[][]; readonly session?: Session.ID; readonly replyTo?: number; readonly live?: boolean }
  const say = Effect.fnUntraced(function* (text: string, extra: Extra = {}) {
    const parts = TelegramFormat.split(text, TelegramFormat.PLAIN)
    let last: number | undefined
    for (const [index, part] of parts.entries()) {
      const sent = yield* post("sendMessage", {
        text: part,
        link_preview_options: { is_disabled: true },
        ...(index === parts.length - 1 && keyboard(extra.buttons)),
        ...(extra.live && { disable_notification: true }),
        ...(index === 0 &&
          extra.replyTo && { reply_parameters: { message_id: extra.replyTo, allow_sending_without_reply: true } }),
      })
      last = sent?.message
      if (!extra.live) newest = Math.max(newest, last ?? 0)
      remember(last, extra.session)
    }
    return last
  })

  /** An answer of the AI, with its headings, lists and code. */
  const tell = Effect.fnUntraced(function* (markdown: string, extra: Extra = {}) {
    const parts = TelegramFormat.split(TelegramFormat.safe(markdown), TelegramFormat.RICH)
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1
      const sent = yield* post("sendRichMessage", {
        rich_message: { markdown: part },
        ...(last && keyboard(extra.buttons)),
      })
      newest = Math.max(newest, sent?.message ?? 0)
      remember(sent?.message, extra.session)
      // Telegram refuses formatting it can't read. The words matter more.
      if (sent && !sent.ok) yield* say(part, last ? extra : { session: extra.session })
    }
  })

  const edit = (message: number, text: string, buttons?: Button[][]) =>
    post("editMessageText", {
      message_id: message,
      text: TelegramFormat.cut(text, TelegramFormat.PLAIN),
      link_preview_options: { is_disabled: true },
      ...keyboard(buttons ?? []),
    })

  const controls = (sessionID: Session.ID): Button[][] => [
    [
      { text: "⏸ Pause", data: `s|${sessionID}` },
      { text: "🤖 Switch AI", data: `w|${sessionID}` },
    ],
  ]

  const name = (session: Pick<Session.Info, "title">) => TelegramFormat.line(session.title || "New chat")
  const folder = (directory: string) => path.basename(directory) || directory
  const at = (directory: string) => Location.Ref.make({ directory: AbsolutePath.make(directory) })
  const get = (sessionID: Session.ID) => sessions.get(sessionID).pipe(Effect.option, Effect.map(Option.getOrUndefined))

  const recent = (limit: number) =>
    sessions.list({ parentID: null, archived: false, order: "desc", limit }).pipe(
      Effect.map((page) => page.data),
      Effect.orElseSucceed((): Session.Info[] => []),
    )

  const topLevel = Effect.fnUntraced(function* (sessionID: Session.ID) {
    let session = yield* get(sessionID)
    while (session?.parentID) session = yield* get(session.parentID)
    return session
  })

  const current = Effect.fnUntraced(function* () {
    const link = yield* deps.link
    const session = link?.session && (yield* get(link.session))
    return session && !session.time.archived ? session : undefined
  })

  /** Only the chat they are in tells what it does, so the messages of the one before it go. */
  const leave = Effect.fnUntraced(function* (to?: Session.ID) {
    for (const sessionID of [...showing.keys()]) if (sessionID !== to) showing.delete(sessionID)
    yield* Effect.forEach([...working.keys()].filter((x) => x !== to), settleWorking, { discard: true })
  })

  const follow = Effect.fnUntraced(function* (sessionID: Session.ID) {
    yield* deps.save((link) => ({ ...link, session: sessionID }))
    yield* leave(sessionID)
  })

  /** Where a new chat starts: the folder they chose, or the one last used. */
  const place = Effect.fnUntraced(function* () {
    const chosen = (yield* deps.link)?.directory
    if (chosen) return chosen
    const last = (yield* recent(1))[0]
    if (last) return last.location.directory
    return (yield* deps.projects.list()).find((x) => x.id !== "global")?.canonical
  })

  const begin = Effect.fnUntraced(function* () {
    const directory = yield* place()
    if (!directory) {
      yield* say("There is no project yet. Open a folder in HitTab on your computer first, then write to me again.")
      return undefined
    }
    // The AI they last used, as the app starts new chats too.
    const model = (yield* deps.link)?.model ?? (yield* recent(20)).find((x) => x.model)?.model
    return yield* sessions
      .create({ location: at(directory), ...(model && { model }) })
      .pipe(Effect.option, Effect.map(Option.getOrUndefined))
  })

  /** Runs one of the app's commands. A project that just opened hasn't loaded them yet. */
  const run = (sessionID: Session.ID, command: string, text: string) =>
    sessions.command({ sessionID, command, text }).pipe(
      Effect.retry({
        while: (error) => error._tag === "Command.NotFoundError",
        schedule: Schedule.spaced("1 second"),
        times: 10,
      }),
    )

  const goalOf = (session: Session.Info) =>
    Rpc.Service.use((rpc) => rpc.call("hittab.goal", "get", { sessionID: session.id })).pipe(
      deps.instances.provide(session),
      Effect.option,
      Effect.map((x) => Option.getOrUndefined(Option.flatMap(x, decodeGoal)) ?? undefined),
    )

  const isRunning = Effect.fnUntraced(function* (sessionID: Session.ID) {
    return (yield* sessions.active).has(sessionID)
  })

  const showWorking = Effect.fnUntraced(function* (session: Session.Info, replyTo?: number) {
    const before = working.get(session.id)
    if (before) yield* post("deleteMessage", { message_id: before.message })
    const place = folder(session.location.directory)
    const message = yield* say(TelegramLive.first(place), {
      session: session.id,
      replyTo,
      live: true,
      buttons: controls(session.id),
    })
    if (message === undefined) return
    const now = Date.now()
    working.set(session.id, {
      folder: place,
      since: now,
      message,
      shown: "",
      now: TelegramLive.thinking(message),
      at: now,
      past: [],
      plan: { done: [], left: [] },
      waiting: 0,
      said: "",
      steps: 0,
      calls: new Map(),
    })
    yield* showPlan(session.id)
  })

  /** Goal, task list and waiting messages, as they are now. */
  const showPlan = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const state = working.get(sessionID)
    const session = state && (yield* get(sessionID))
    if (!session) return
    const goal = yield* goalOf(session)
    const lined = yield* sessions.inbox(sessionID).pipe(Effect.orElseSucceed(() => []))
    state.waiting = lined.filter((x) => x.type === "user" && x.delivery === "queue").length
    if (goal?.status !== "active") return void (state.plan = { ...state.plan, goal: undefined })
    const { now, done, left } = state.plan
    // The task list is newer than the reviewer's, which only looks between rounds.
    const isListed = done.length + left.length > 0 || now !== undefined
    state.plan = isListed
      ? { ...state.plan, goal: goal.objective }
      : { goal: goal.objective, done: goal.finished ?? [], left: goal.left ?? [] }
  })

  /** Work that began on the computer, or a goal's next round, is told too. */
  const showStarted = Effect.fnUntraced(function* (sessionID: Session.ID) {
    // Whoever started it from Telegram gets the message right away.
    yield* Effect.sleep("2 seconds")
    const link = yield* deps.link
    if (link?.session !== sessionID || !started.has(sessionID) || working.has(sessionID)) return
    if (retrying.has(sessionID)) return
    const session = yield* get(sessionID)
    if (!session || session.parentID) return
    yield* showWorking(session)
    if (!started.has(sessionID)) yield* settleWorking(sessionID)
  })

  /** Sends the message again below newer ones, where it can be seen, and takes the old one away. */
  const move = Effect.fnUntraced(function* (sessionID: Session.ID, state: TelegramLive.State, text: string) {
    const message = yield* say(text, {
      session: sessionID,
      live: true,
      buttons: controls(sessionID),
    })
    if (message === undefined) return
    // The work can end while the message is on its way.
    const old = working.get(sessionID) === state ? state.message : message
    if (old !== message) state.message = message
    yield* post("deleteMessage", { message_id: old })
  })

  const sendPicture = Effect.fnUntraced(function* (session: Session.Info, picture: Picture, caption: string, replace?: number) {
    const link = yield* deps.link
    if (!link || link.pictures === false) return undefined
    const sent = yield* relay.photo(link.device, { ...picture, caption, replace })
    if (!sent?.ok) return undefined
    const message = sent.message ?? replace
    newest = Math.max(newest, message ?? 0)
    remember(message, session.id)
    return message
  })

  /** Keeps what the AI just looked at: its browser, the screen or a picture file. */
  const looked = Effect.fnUntraced(function* (sessionID: Session.ID, uri: string, mime: string) {
    const data = uri.match(/^data:[^,]*;base64,(.+)$/s)?.[1]
    if (!data || data.length > (PICTURE_MOST * 4) / 3 || !PICTURE_TYPES.has(mime)) return
    const link = yield* deps.link
    const session = yield* topLevel(sessionID)
    if (!session || link?.session !== session.id || link.pictures === false) return
    const state = showing.get(session.id) ?? { at: 0 }
    if (state.last === data) return
    state.last = data
    state.next = { bytes: Buffer.from(data, "base64"), mime }
    showing.set(session.id, state)
  })

  const showPicture = Effect.fnUntraced(function* (sessionID: Session.ID, state: Showing) {
    const picture = state.next
    const session = picture && (yield* get(sessionID))
    if (!session) return
    state.next = undefined
    state.at = Date.now()
    state.message = (yield* sendPicture(session, picture, `📷 ${name(session)}`, state.message)) ?? state.message
  })

  const showPictures = Effect.suspend(() =>
    Effect.forEach(
      [...showing].filter(([, state]) => state.next && Date.now() - state.at >= PICTURE_EVERY).slice(0, 3),
      ([sessionID, state]) => showPicture(sessionID, state),
      { discard: true },
    ),
  ).pipe(Effect.ignoreCause({ log: "Warn", message: "Failed to send a picture to Telegram" }))

  /** The last picture stays as the turn ends. The next turn starts a new one. */
  const settlePicture = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const state = showing.get(sessionID)
    showing.delete(sessionID)
    if (state) yield* showPicture(sessionID, state)
  })

  /** Pictures in an answer that are files of the project. Any other path could make this computer reach out somewhere. */
  const showNamed = Effect.fnUntraced(function* (session: Session.Info, markdown: string) {
    const root = session.location.directory
    const isInside = (file: string, of: string) => file.startsWith(of.endsWith(path.sep) ? of : of + path.sep)
    for (const named of [...new Set(TelegramFormat.pictures(markdown))].slice(0, 4)) {
      const mime = PICTURES[path.extname(named).toLowerCase()]
      if (!mime || /^(https?|data):/i.test(named)) continue
      const bytes = yield* Effect.tryPromise(async () => {
        const file = path.resolve(root, named.startsWith("file:") ? fileURLToPath(named) : decodeURI(named))
        if (!isInside(file, root)) return undefined
        const real = await fs.realpath(file)
        if (!isInside(real, await fs.realpath(root)) || (await fs.stat(real)).size > PICTURE_MOST) return undefined
        return await fs.readFile(real)
      }).pipe(Effect.orElseSucceed(() => undefined))
      if (bytes) yield* sendPicture(session, { bytes, mime }, `🖼 ${path.basename(named)}`)
    }
  })

  /** A question must stay the last thing they see until it has an answer. */
  const isAsking = (sessionID: Session.ID) =>
    [...asking.values(), ...asked.values()].some((item) => item.sessionID === sessionID)

  /** Rewrites the messages that fell behind. Telegram takes about one change a second in a chat. */
  const refresh = Effect.suspend(() =>
    Effect.forEach(
      [...working].slice(0, 3),
      ([sessionID, state]) => {
        const text = TelegramLive.render(state, Date.now())
        const isBuried = newest > state.message && !isAsking(sessionID)
        if (text === state.shown && !isBuried) return Effect.void
        state.shown = text
        if (isBuried) return move(sessionID, state, text)
        return edit(state.message, text, controls(sessionID))
      },
      { discard: true },
    ),
  ).pipe(
    Effect.andThen(
      Effect.suspend(() => (working.size > 0 ? post("sendChatAction", { action: "typing" }) : Effect.void)),
    ),
    Effect.ignoreCause({ log: "Warn", message: "Failed to update Telegram" }),
  )

  const doing = (sessionID: Session.ID, change: (state: TelegramLive.State) => string | undefined, detail = false) =>
    Effect.sync(() => {
      const state = working.get(sessionID)
      const now = state && change(state)
      if (state && now) TelegramLive.advance(state, now, Date.now(), detail)
    })

  const settleWorking = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const state = working.get(sessionID)
    if (!state) return
    working.delete(sessionID)
    yield* post("deleteMessage", { message_id: state.message })
  })

  /** The files the last turn changed, each a button that shows its old and new lines. */
  const showChanges = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const files = (yield* sessions.diff({ sessionID, context: 3 }).pipe(Effect.orElseSucceed(() => []))).filter(
      (x) => !x.more && (x.additions > 0 || x.deletions > 0),
    )
    if (files.length === 0) return
    const key = String(++lists)
    changes.set(key, files)
    const oldest = changes.size > LISTED * 4 ? changes.keys().next().value : undefined
    if (oldest !== undefined) changes.delete(oldest)
    const total = (of: "additions" | "deletions") => files.reduce((sum, x) => sum + x[of], 0)
    const more = files.length - LISTED
    yield* say(
      `📂 ${files.length} ${files.length === 1 ? "file" : "files"} changed, +${total("additions")} −${total("deletions")} lines. Tap one to compare the old and new code.${more > 0 ? ` ${more} more are on your computer.` : ""}`,
      {
        session: sessionID,
        buttons: files
          .slice(0, LISTED)
          .map((x, index) => [
            { text: `${TelegramFormat.fileName(x.file)}  +${x.additions} −${x.deletions}`, data: `d|${key}|${index}` },
          ]),
      },
    )
  })

  const setGoal = Effect.fnUntraced(function* (text: string) {
    const session = (yield* current()) ?? (yield* begin())
    if (!session) return
    yield* follow(session.id)
    yield* run(session.id, "goal", text)
    yield* say(
      `🎯 Goal set: ${TelegramFormat.line(text, 200)}\n\nIt keeps working until this is done, and tells you here.`,
      { session: session.id, buttons: [[{ text: "⏸ Pause", data: `s|${session.id}` }]] },
    )
  })

  const rewordGoal = Effect.fnUntraced(function* (sessionID: Session.ID, objective: string) {
    const session = yield* get(sessionID)
    if (!session) return yield* say("That chat was deleted.")
    const result = yield* Rpc.Service.use((rpc) => rpc.call("hittab.goal", "edit", { sessionID, objective })).pipe(
      deps.instances.provide(session),
      Effect.map((x) => Option.getOrUndefined(decodeEdited(x))),
      Effect.orElseSucceed(() => undefined),
    )
    if (!result || result.problem) return yield* say(result?.problem ?? "The goal couldn't be changed. Try again.")
    yield* say(`✏️ Goal changed: ${TelegramFormat.line(objective, 200)}\n\nWhat is already done still counts. HitTab carries on with what's left.`, { session: sessionID })
    if (yield* isRunning(sessionID)) yield* showWorking(session)
  })

  const showGoal = Effect.fnUntraced(function* () {
    const session = yield* current()
    const goal = session && (yield* goalOf(session))
    if (!session || !goal || goal.status === "complete") {
      wantsGoal = true
      const done = goal ? `The last goal is done: ${TelegramFormat.line(goal.objective, 200)}\n\n` : ""
      return yield* say(`${done}What should HitTab keep working on until it's done? Write it as your next message.`)
    }
    const paused = goal.status === "paused"
    yield* say(
      `🎯 ${goal.objective}\n\n${paused ? "Paused" : "Working on it"}${goal.reason ? `: ${goal.reason}` : "."}`,
      {
        session: session.id,
        buttons: [
          [
            paused
              ? { text: "▶️ Resume", data: `r|${session.id}` }
              : { text: "⏸ Pause", data: `s|${session.id}` },
            { text: "✏️ Edit goal", data: `e|${session.id}` },
          ],
          [
            { text: "Remove goal", data: `x|${session.id}` },
            { text: "Set another goal", data: "g" },
          ],
        ],
      },
    )
  })

  const stop = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const session = yield* get(sessionID)
    if (!session) return yield* say("That chat was deleted.")
    const goal = yield* goalOf(session)
    const was = yield* sessions.interrupt(sessionID)
    if (goal?.status === "active") yield* run(sessionID, "goal", "pause").pipe(Effect.ignore)
    yield* settleWorking(sessionID)
    if (!was && goal?.status !== "active") return yield* say(`${name(session)} isn't working on anything.`)
    yield* say(`⏸ Paused: ${name(session)}`, {
      session: sessionID,
      buttons: [
        [
          { text: "▶️ Resume", data: `r|${sessionID}` },
          { text: "🤖 Switch AI", data: `w|${sessionID}` },
        ],
      ],
    })
  })

  const pause = Effect.fnUntraced(function* () {
    const session = yield* current()
    if (session && ((yield* isRunning(session.id)) || (yield* goalOf(session))?.status === "active"))
      return yield* stop(session.id)
    const running = yield* active()
    if (running.length === 0) return yield* say("Nothing is running.")
    if (running.length === 1 && running[0]) return yield* stop(running[0].id)
    yield* say("Which one?", {
      buttons: running.slice(0, LISTED).map((x) => [{ text: `⏸ ${name(x)}`, data: `s|${x.id}` }]),
    })
  })

  const resume = Effect.fnUntraced(function* (sessionID?: Session.ID) {
    const session = sessionID ? yield* get(sessionID) : yield* current()
    if (!session) return yield* say("Nothing is paused in this chat. Open another one with /chats.")
    if (yield* isRunning(session.id)) return yield* say(`${name(session)} is already working.`)
    yield* follow(session.id)
    if ((yield* goalOf(session))?.status === "paused") yield* run(session.id, "goal", "resume")
    else if (session.outcome === "interrupted" || session.outcome === "failed")
      yield* sessions.prompt({ sessionID: session.id, text: "Continue where you stopped." })
    else return yield* say("Nothing is paused in this chat. Write what you want done.")
    yield* showWorking(session)
  })

  const active = Effect.fnUntraced(function* () {
    const all = yield* Effect.forEach([...(yield* sessions.active)], topLevel)
    return [...new Map(all.flatMap((x) => (x ? [[x.id, x] as const] : []))).values()]
  })

  const status = Effect.fnUntraced(function* () {
    const session = yield* current()
    const running = yield* active()
    const unanswered = asking.size + asked.size
    const model = session?.model ?? (yield* deps.link)?.model
    const now = Date.now()
    const minutes = (id: Session.ID) => {
      const since = started.get(id)
      return since === undefined ? "" : `, for ${Math.max(1, Math.round((now - since) / 60_000))} min`
    }
    yield* say(
      [
        running.length === 0
          ? "Nothing is running."
          : `Running now:\n${running.map((x) => `• ${name(x)} (${folder(x.location.directory)}${minutes(x.id)})`).join("\n")}`,
        unanswered > 0 && `Waiting for your answer: ${unanswered}. Look for the question above.`,
        session
          ? `You're writing to: ${name(session)} (${folder(session.location.directory)})`
          : "Your next message starts a new chat.",
        model && `AI: ${model.id}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      {
        session: session?.id,
        buttons: [
          ...running.slice(0, LISTED).map((x) => [{ text: `⏸ Pause ${name(x)}`, data: `s|${x.id}` }]),
          [{ text: "🤖 Switch AI", data: session ? `w|${session.id}` : "w" }],
        ],
      },
    )
  })

  const chats = Effect.fnUntraced(function* () {
    const list = yield* recent(LISTED)
    if (list.length === 0) return yield* say("No chats yet. Write what you want done to start one.")
    const [running, now] = [yield* sessions.active, yield* current()]
    yield* say("Your latest chats. Tap one to carry on in it.", {
      buttons: list.map((x) => [
        {
          text: `${x.id === now?.id ? "✅ " : running.has(x.id) ? "🛠 " : ""}${name(x)} · ${folder(x.location.directory)}`,
          data: `c|${x.id}`,
        },
      ]),
    })
  })

  const lastAnswer = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const latest = yield* sessions
      .messages({ sessionID, order: "desc", limit: 50 })
      .pipe(Effect.orElseSucceed(() => []))
    const said = latest.map((x) =>
      x.type === "assistant"
        ? x.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n").trim()
        : undefined,
    )
    const last = said.find((x) => x !== undefined) ?? ""
    // Sent back to steps it left open, the AI often only adds a line to the report it had just given.
    const back = latest.findIndex((x) => x.type === "user" || (x.type === "synthetic" && x.metadata?.source === "steps" && x.description))
    if (latest[back]?.type !== "synthetic") return last
    const prompt = latest.findIndex((x) => x.type === "user")
    const report = said.slice(back, prompt < 0 ? undefined : prompt).find(Boolean) ?? ""
    return report.length > last.length ? [report, last].filter(Boolean).join("\n\n") : last
  })

  const openChat = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const session = yield* get(sessionID)
    if (!session) return yield* say("That chat was deleted.")
    yield* follow(sessionID)
    const running = yield* isRunning(sessionID)
    const answer = yield* lastAnswer(sessionID)
    yield* say(
      `💬 ${name(session)} (${folder(session.location.directory)})\n\n${answer ? `${TelegramFormat.cut(answer, 1_500)}\n\n` : ""}${running ? "It's working right now. " : ""}Your messages go here now, and only this chat writes to you.`,
      { session: sessionID },
    )
    if (running) yield* showWorking(session)
  })

  const newChat = Effect.fnUntraced(function* (message: TelegramRelay.Update & { type: "message" }, text: string) {
    yield* deps.save(({ session: _, ...link }) => link)
    yield* leave()
    if (text) return yield* prompt({ ...message, text, replyTo: undefined })
    const places = (yield* recent(50)).map((x) => x.location.directory)
    const projects = (yield* deps.projects.list()).flatMap((x) => (x.id === "global" ? [] : [x.canonical]))
    folders = [...new Set([...places, ...projects])].slice(0, LISTED)
    const directory = yield* place()
    if (!directory)
      return yield* say("There is no project yet. Open a folder in HitTab on your computer first, then come back.")
    yield* say(
      `New chat in ${folder(directory)}. Write what you want done.${folders.length > 1 ? "\n\nOr choose another project:" : ""}`,
      folders.length > 1
        ? {
            buttons: folders.map((x, index) => [
              { text: `${x === directory ? "✅ " : ""}${folder(x)}`, data: `n|${index}` },
            ]),
          }
        : {},
    )
  })

  const modelsIn = (directory: string) =>
    Model.Service.use((x) => x.available()).pipe(
      Effect.provide(deps.locations.get(at(directory))),
      Effect.orElseSucceed((): readonly Model.Info[] => []),
    )

  /** A chat nobody chose a model for uses its project's. */
  const modelOf = Effect.fnUntraced(function* (session: Session.Info) {
    if (session.model) return session.model
    const model = yield* Model.Service.use((x) => x.default()).pipe(
      Effect.provide(deps.locations.get(session.location)),
      Effect.orElseSucceed(() => undefined),
    )
    return model && Model.Ref.make({ id: model.id, providerID: model.providerID })
  })

  const choiceButtons = (key: string, choice: Choice, from: number): Button[][] => [
    ...choice.models
      .slice(from, from + MODELS)
      .map((x, index) => [{ text: x.name, data: `m|${key}|${from + index}` }]),
    ...(choice.models.length > MODELS
      ? [[{ text: "More models", data: `l|${key}|${from + MODELS < choice.models.length ? from + MODELS : 0}` }]]
      : []),
  ]

  /** Lists the models for a chat, or for the one they are writing in. */
  const chooseModel = Effect.fnUntraced(function* (search: string, sessionID?: Session.ID, carriesOn = false) {
    const session = sessionID ? yield* get(sessionID) : yield* current()
    if (sessionID && !session) return yield* say("That chat was deleted.")
    const directory = session?.location.directory ?? (yield* place())
    if (!directory) return yield* say("Open a project in HitTab on your computer first.")
    const available = yield* modelsIn(directory)
    const ref = (x: { providerID: string; id: string }) => `${x.providerID}/${x.id}`
    const used = [...new Set((yield* recent(50)).flatMap((x) => (x.model ? [ref(x.model)] : [])))]
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    const found = available
      .filter((x) => words.every((word) => `${x.name} ${ref(x)}`.toLowerCase().includes(word)))
      // The ones they use come first.
      .toSorted((a, b) => (used.indexOf(ref(a)) >>> 0) - (used.indexOf(ref(b)) >>> 0))
    if (found.length === 0)
      return yield* say(
        search ? `No model matches "${TelegramFormat.line(search)}".` : "Connect an AI in HitTab on your computer first.",
      )
    const now = session ? yield* modelOf(session) : (yield* deps.link)?.model
    const choice: Choice = {
      models: found.map((x) => ({
        ref: Model.Ref.make({ id: x.id, providerID: x.providerID }),
        // The same model can come from more than one provider.
        name: `${now && ref(now) === ref(x) ? "✅ " : ""}${x.name}${found.some((y) => y !== x && y.name === x.name) ? ` · ${x.providerID}` : ""}`,
      })),
      text: [
        session ? `Choose the AI for ${name(session)}.` : "Choose the AI for your next chat.",
        carriesOn && "It carries on with the one you tap.",
        found.length > MODELS && "To find one by name, write it like this: /model sonnet",
      ]
        .filter(Boolean)
        .join("\n\n"),
      sessionID: session?.id,
      carriesOn,
    }
    const key = String(++lists)
    choices.set(key, choice)
    const oldest = choices.size > LISTED * 4 ? choices.keys().next().value : undefined
    if (oldest !== undefined) choices.delete(oldest)
    yield* say(choice.text, { session: session?.id, buttons: choiceButtons(key, choice, 0) })
  })

  const switchModel = Effect.fnUntraced(function* (choice: Choice, index: number, shown: number) {
    const chosen = choice.models[index]
    if (!chosen) return
    const title = chosen.name.replace("✅ ", "")
    const session = choice.sessionID && (yield* get(choice.sessionID))
    if (choice.sessionID && !session) return yield* edit(shown, "That chat was deleted.")
    // A helper's model is its own, not the one for new chats.
    if (!session || !session.parentID) yield* deps.save((link) => ({ ...link, model: chosen.ref }))
    if (!session) return yield* edit(shown, `🤖 ${title} answers in your next chat.`)
    yield* sessions.switchModel({ sessionID: session.id, model: chosen.ref })
    stuck.delete(session.id)
    if (yield* isRunning(session.id))
      return yield* edit(shown, `🤖 ${title} takes over at the next step of ${name(session)}.`)
    const isPaused = session.outcome === "interrupted" || (yield* goalOf(session))?.status === "paused"
    const canContinue = isPaused || session.outcome === "failed"
    if (choice.carriesOn && canContinue && !session.parentID) {
      yield* edit(shown, `🤖 ${title} carries on with ${name(session)}.`)
      return yield* resume(session.id)
    }
    yield* edit(
      shown,
      `🤖 ${title} answers in ${name(session)} from now on.`,
      canContinue ? [[{ text: "▶️ Resume", data: `r|${session.id}` }]] : undefined,
    )
  })

  /** The AI doesn't answer and is asked again later, which can take hours when a limit is reached. */
  const waiting = Effect.fnUntraced(function* (sessionID: Session.ID, attempt: number, at: number, error: string) {
    const wait = at - Date.now()
    const session = yield* topLevel(sessionID)
    if (!session) return
    const again = `It tries again in ${TelegramLive.time(Math.max(wait, 10_000))}`
    yield* doing(session.id, () => `⏳ The AI isn't answering. ${again}`)
    const link = yield* deps.link
    if (stuck.has(sessionID) || retrying.has(sessionID) || (wait < STUCK && attempt < STUCK_TRIES)) return
    if (link?.session !== session.id) return
    stuck.add(sessionID)
    const stopped = yield* get(sessionID)
    const model = stopped && (yield* modelOf(stopped))
    const title = model && (yield* modelsIn(session.location.directory)).find((x) => x.id === model.id && x.providerID === model.providerID)?.name
    yield* say(
      `⏳ ${title ?? "The AI"} isn't answering${sessionID === session.id ? "" : " a helper"} in ${name(session)}. ${error}\n\n${again} by itself. You can also switch to another AI now.`,
      {
        session: session.id,
        buttons: [
          [
            { text: "🤖 Switch AI", data: `w|${sessionID}` },
            { text: "⏸ Pause", data: `s|${session.id}` },
          ],
        ],
      },
    )
  })

  const pictures = Effect.fnUntraced(function* () {
    const isOn = (yield* deps.link)?.pictures === false
    yield* deps.save((link) => ({ ...link, pictures: isOn }))
    yield* say(
      isOn
        ? "📷 Pictures are on. You see what HitTab looks at, such as its browser."
        : "Pictures are off. Send /pictures to turn them on again.",
    )
  })

  const approvals = Effect.fnUntraced(function* () {
    const directory = (yield* current())?.location.directory ?? (yield* place())
    if (!directory) return yield* say("Open a project in HitTab on your computer first.")
    const mode = yield* Permission.Service.use((x) => x.mode()).pipe(
      Effect.provide(deps.locations.get(at(directory))),
      Effect.orElseSucceed(() => undefined),
    )
    folders = [directory]
    yield* say(
      `What should HitTab ask you about in ${folder(directory)}?\n\n${MODES.map(([, title, about]) => `${title}: ${about}`).join("\n\n")}`,
      { buttons: MODES.map(([id, title]) => [{ text: `${id === mode ? "✅ " : ""}${title}`, data: `a|${id}` }]) },
    )
  })

  const sayNewer = (next: string) =>
    say(
      `🆕 HitTab ${next} is out. This computer has ${deps.app.version}.\n\nTo update, HitTab closes and opens again. Then it carries on with what it was doing.`,
      { buttons: [[{ text: "⬆️ Update now", data: "v" }]] },
    )

  /** Says whether there is a newer HitTab. Once they tapped its button in `shown`, the app on this computer gets it. */
  const updateApp = Effect.fnUntraced(function* (shown?: number) {
    const next = yield* TelegramUpdate.newest(deps.http)
    if (!next) return yield* say("HitTab couldn't look for a new version. Check that your computer is online, then send /update again.")
    if (!TelegramUpdate.isNewer(next, deps.app.version))
      return yield* say(`✅ This computer has the newest HitTab, version ${deps.app.version}.`)
    if (shown === undefined) return yield* sayNewer(next)
    const mine = ++updates
    yield* edit(shown, `⏳ HitTab ${next} is on its way. Leave HitTab open on your computer: it closes and opens again by itself, and I'll write here when it's done.`)
    yield* deps.save((link) => ({ ...link, updatedFrom: deps.app.version }))
    yield* deps.bus.publish(TuiEvent.CommandExecute, { command: TelegramUpdate.COMMAND }, { global: true })
    // The update ends this process, so whoever is still here after a while has to say that it didn't work.
    yield* Effect.sleep(UPDATE_TAKES).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          mine === updates
            ? say(
                "HitTab isn't updated yet. If it's open on your computer, the download may just be slow. If it isn't, open it there and try again.",
                { buttons: [[{ text: "⬆️ Try again", data: "v" }]] },
              )
            : Effect.void,
        ),
      ),
      Effect.forkIn(deps.scope),
    )
  })

  /** Tells that an update they asked for is done, and once about each new version. */
  const news = Effect.gen(function* () {
    const link = yield* deps.link
    if (!link) return yield* Effect.sleep("3 seconds")
    if (link.updatedFrom && link.updatedFrom !== deps.app.version) {
      yield* deps.save(({ updatedFrom: _, ...rest }) => rest)
      yield* say(`✅ Done. This computer has HitTab ${deps.app.version} now.`)
    }
    const next = yield* TelegramUpdate.newest(deps.http)
    if (next && next !== link.told && TelegramUpdate.isNewer(next, deps.app.version)) {
      yield* deps.save((link) => ({ ...link, told: next }))
      yield* sayNewer(next)
    }
    yield* Effect.sleep("3 hours")
  }).pipe(Effect.forever)

  const attach = Effect.fnUntraced(function* (file: { id: string; name: string; mime: string }) {
    const link = yield* deps.link
    const bytes = link && (yield* relay.file(link.device, file.id))
    if (!bytes) return undefined
    return { uri: `data:${file.mime};base64,${Buffer.from(bytes).toString("base64")}`, name: file.name }
  })

  const prompt = Effect.fnUntraced(function* (message: TelegramRelay.Update & { type: "message" }) {
    const file = message.file && (yield* attach(message.file))
    if (message.file && !file) return yield* say("That file couldn't be fetched from Telegram. Send it again.")
    const reply = message.replyTo === undefined ? undefined : origin.get(message.replyTo)
    const session = (reply && (yield* get(reply))) ?? (yield* current()) ?? (yield* begin())
    if (!session) return
    const before = (yield* deps.link)?.session
    yield* follow(session.id)
    if (before && before !== session.id) yield* say(`💬 You're in ${name(session)} now.`, { session: session.id })
    const busy = yield* isRunning(session.id)
    const admitted = yield* sessions.prompt({
      sessionID: session.id,
      text: message.text || "Look at this file.",
      ...(file && { files: [file] }),
      // What it does now is finished first. They can still put this before it.
      ...(busy && { delivery: "queue" as const }),
    })
    if (!busy || !working.has(session.id)) yield* showWorking(session, message.message)
    yield* showPlan(session.id)
    if (!busy) return
    const waiting = working.get(session.id)?.waiting ?? 1
    yield* say(
      `📥 ${waiting > 1 ? `Number ${waiting} in line.` : "In line."} HitTab finishes what it's doing first, then does this by itself.`,
      {
        session: session.id,
        replyTo: message.message,
        buttons: [
          [
            { text: "⚡ Do it now", data: `q|${session.id}|${admitted.id}` },
            { text: "🗑 Remove", data: `u|${session.id}|${admitted.id}` },
          ],
        ],
      },
    )
  })

  const field = (item: Asked) => item.form.fields[item.index]
  const optionsOf = (x: Form.Field | undefined) =>
    x?.type === "string" || x?.type === "multiselect"
      ? (x.options ?? [])
      : x?.type === "boolean"
        ? [
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ]
        : []
  const isOpen = (x: Form.Field | undefined) =>
    x !== undefined &&
    (x.type === "number" ||
      x.type === "integer" ||
      ((x.type === "string" || x.type === "multiselect") && (x.custom === true || !x.options?.length)))

  const formText = (item: Asked) => {
    const now = field(item)
    const other = item.other && `💬 From another chat: ${item.other}`
    if (!now || now.type === "external") return `${other ? `${other}\n\n` : ""}❓ ${item.form.title}\n\nAnswer this in HitTab on your computer.`
    const about = optionsOf(now).flatMap((x) => ("description" in x && x.description ? [`${x.label}: ${x.description}`] : []))
    return [
      other,
      `❓ ${now.description || now.title || item.form.title}`,
      about.join("\n"),
      isOpen(now) && (optionsOf(now).length > 0 ? "Tap an answer, or write your own." : "Write your answer."),
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  const formButtons = (key: string, item: Asked): Button[][] => {
    const now = field(item)
    if (!now || now.type === "external") return now ? [[{ text: "Open the page", url: now.url }]] : []
    const choices = optionsOf(now).map((x, index) => [
      { text: `${item.picked.has(index) ? "✅ " : ""}${TelegramFormat.line(x.label)}`, data: `f|${key}|${index}` },
    ])
    return [
      ...choices,
      [
        ...(now.type === "multiselect" ? [{ text: "Done", data: `f|${key}|done` }] : []),
        { text: "Don't answer", data: `f|${key}|skip` },
      ],
    ]
  }

  const showForm = Effect.fnUntraced(function* (key: string, item: Asked) {
    const message = yield* say(formText(item), { session: item.sessionID, buttons: formButtons(key, item) })
    // It can be answered on the computer while this is sent.
    if (asked.has(key)) item.message = message
    else if (message !== undefined) yield* edit(message, `${formText(item)}\n\nAnswered on the computer.`)
  })

  /** Saves the answer to the question on screen, and asks the next one or sends them all. */
  const answer = Effect.fnUntraced(function* (key: string, item: Asked, value: Form.Value, shown: string) {
    const now = field(item)
    if (!now) return
    item.answer[now.key] = value
    if (item.message !== undefined) yield* edit(item.message, `${formText(item)}\n\n➡️ ${shown}`)
    item.picked.clear()
    const holds = (x: Form.Field) =>
      x.type === "external" ||
      (x.when ?? []).every((when) => {
        const given = item.answer[when.key]
        if (given === undefined) return false
        const same = Array.isArray(given) ? given.includes(String(when.value)) : given === when.value
        return when.op === "eq" ? same : !same
      })
    do item.index++
    while (field(item) && !holds(item.form.fields[item.index]!))
    if (field(item)) return yield* showForm(key, item)
    asked.delete(key)
    const session = yield* get(item.sessionID)
    if (!session) return
    yield* Forms.Service.use((x) => x.reply({ id: item.form.id, answer: item.answer })).pipe(
      deps.instances.provide(session),
      Effect.catch(() => say("That answer wasn't taken. Answer it in HitTab on your computer.")),
    )
  })

  const typed = Effect.fnUntraced(function* (text: string, replyTo: number | undefined) {
    const now = yield* deps.link
    const entry = [...asked].findLast(([, item]) =>
      replyTo === undefined ? item.sessionID === now?.session && isOpen(field(item)) : item.message === replyTo,
    )
    if (!entry) return false
    const [key, item] = entry
    const x = field(item)
    if (x?.type === "number" || x?.type === "integer") {
      const value = Number(text)
      if (!Number.isFinite(value) || (x.type === "integer" && !Number.isInteger(value))) {
        yield* say("Write a number.")
        return true
      }
      yield* answer(key, item, value, text)
      return true
    }
    if (!isOpen(x)) return false
    const chosen = optionsOf(x).filter((_, index) => item.picked.has(index))
    yield* answer(key, item, x?.type === "multiselect" ? [...chosen.map((y) => y.value), text] : text, text)
    return true
  })

  const message = Effect.fnUntraced(function* (update: TelegramRelay.Update & { type: "message" }) {
    newest = Math.max(newest, update.message)
    const command = update.file ? undefined : TelegramFormat.command(update.text)
    const goalNext = wantsGoal
    const goalToEdit = editsGoal
    wantsGoal = false
    editsGoal = undefined
    if (!command) {
      if (goalToEdit && update.text) return yield* rewordGoal(goalToEdit, update.text)
      if (goalNext && update.text) return yield* setGoal(update.text)
      if (!update.file && (yield* typed(update.text, update.replyTo))) return
      return yield* prompt(update)
    }
    switch (command.name) {
      case "start":
      case "help":
        return yield* say(TelegramFormat.HELP)
      case "new":
        return yield* newChat(update, command.text)
      case "chats":
        return yield* chats()
      case "goal":
        if (command.text === "pause") return yield* pause()
        if (command.text === "resume") return yield* resume()
        return command.text ? yield* setGoal(command.text) : yield* showGoal()
      case "pause":
      case "stop":
        return yield* pause()
      case "resume":
      case "unpause":
        return yield* resume()
      case "status":
        return yield* status()
      case "model":
        return yield* chooseModel(command.text)
      case "pictures":
        return yield* pictures()
      case "approvals":
        return yield* approvals()
      case "update":
        return yield* updateApp()
    }
    // The app's own commands and the project's, such as /review.
    const session = (yield* current()) ?? (yield* begin())
    if (!session) return
    yield* run(session.id, command.name, command.text).pipe(
      Effect.andThen(follow(session.id)),
      Effect.andThen(showWorking(session)),
      Effect.catchTag("Command.NotFoundError", () =>
        say(`There is no /${command.name}. Send /help to see what you can do.`),
      ),
    )
  })

  const decide = Effect.fnUntraced(function* (requestID: string, decision: string, shown: number) {
    const item = asking.get(requestID)
    const session = item && (yield* get(item.sessionID))
    if (!item || !session) return yield* edit(shown, "This doesn't need an answer any more.")
    const reply = decision === "once" || decision === "always" ? decision : "reject"
    asking.delete(requestID)
    if (reply === "reject") refused.add(session.id)
    const done = yield* Permission.Service.use((x) =>
      x.reply({ requestID: PermissionEvent.ID.make(requestID), reply }),
    ).pipe(
      deps.instances.provide(session),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    const words = !done
      ? "This doesn't need an answer any more."
      : reply === "once"
        ? "✅ Allowed once"
        : reply === "always"
          ? "✅ Always allowed"
          : "❌ Not allowed. Write what it should do instead."
    yield* edit(shown, `${item.text}\n\n${words}`)
  })

  const tap = Effect.fnUntraced(function* (update: TelegramRelay.Update & { type: "tap" }) {
    // Telegram shows a spinner on the button until this.
    yield* post("answerCallbackQuery", { callback_query_id: update.query }).pipe(Effect.forkIn(deps.scope))
    const [kind = "", one = "", two = ""] = update.data.split("|")
    const sessionID = Option.getOrUndefined(decodeSession(one))
    if (kind === "p") return yield* decide(two, one, update.message)
    if (kind === "g") {
      wantsGoal = true
      return yield* say("Write the new goal as your next message.")
    }
    if (kind === "d") {
      const file = changes.get(one)?.[Number(two)]
      if (!file) return yield* say("That list is too old. Open the chat in HitTab on your computer to see the change.")
      return yield* tell(TelegramFormat.diff(file))
    }
    if (kind === "f") {
      const item = asked.get(one)
      if (!item || item.message !== update.message) return yield* edit(update.message, "This was already answered.")
      const now = field(item)
      if (two === "skip") {
        asked.delete(one)
        const session = yield* get(item.sessionID)
        yield* edit(update.message, `${formText(item)}\n\nNot answered.`)
        if (session)
          yield* Forms.Service.use((x) => x.cancel(item.form.id)).pipe(deps.instances.provide(session), Effect.ignore)
        return
      }
      const options = optionsOf(now)
      if (now?.type === "multiselect") {
        if (two !== "done") {
          const index = Number(two)
          if (!item.picked.delete(index)) item.picked.add(index)
          return yield* edit(update.message, formText(item), formButtons(one, item))
        }
        const chosen = options.filter((_, index) => item.picked.has(index))
        return yield* answer(one, item, chosen.map((x) => x.value), chosen.map((x) => x.label).join(", ") || "None")
      }
      const choice = options[Number(two)]
      if (choice) yield* answer(one, item, now?.type === "boolean" ? choice.value === "true" : choice.value, choice.label)
      return
    }
    if (kind === "n") {
      const directory = folders[Number(one)]
      if (!directory) return yield* say("That list is too old. Send /new again.")
      yield* deps.save(({ session: _, ...link }) => ({ ...link, directory }))
      return yield* edit(update.message, `New chat in ${folder(directory)}. Write what you want done.`)
    }
    if (kind === "m" || kind === "l") {
      const choice = choices.get(one)
      if (!choice) return yield* say("That list is too old. Send /model again.")
      if (kind === "m") return yield* switchModel(choice, Number(two), update.message)
      return yield* edit(update.message, choice.text, choiceButtons(one, choice, Number(two)))
    }
    if (kind === "w") return yield* chooseModel("", sessionID, two === "go")
    if (kind === "v") return yield* updateApp(update.message)
    if (kind === "a") {
      const [mode, directory] = [MODES.find(([id]) => id === one), folders[0]]
      if (!mode || !directory) return yield* say("That list is too old. Send /approvals again.")
      yield* Permission.Service.use((x) => x.setMode(mode[0])).pipe(Effect.provide(deps.locations.get(at(directory))))
      return yield* edit(update.message, `${folder(directory)}: ${mode[1]}. ${mode[2]}`)
    }
    if (!sessionID) return
    if (kind === "c") return yield* openChat(sessionID)
    if (kind === "s") return yield* stop(sessionID)
    if (kind === "r") return yield* resume(sessionID)
    if ((kind === "q" || kind === "u") && two) {
      const inboxID = SessionMessage.ID.make(two)
      const change = kind === "q" ? sessions.steerInbox : sessions.cancelInbox
      const isChanged = yield* change({ sessionID, inboxID }).pipe(Effect.as(true), Effect.orElseSucceed(() => false))
      yield* showPlan(sessionID)
      if (!isChanged) return yield* edit(update.message, "HitTab already started on this.")
      return yield* edit(
        update.message,
        kind === "q" ? "⚡ HitTab does this at its next step, then goes back to the rest." : "Removed. HitTab won't do this one.",
      )
    }
    if (kind === "e") {
      const session = yield* get(sessionID)
      const goal = session && (yield* goalOf(session))
      if (!goal) return yield* say("There is no goal in that chat anymore.")
      wantsGoal = false
      editsGoal = sessionID
      return yield* say(`Write the goal's new words as your next message. Now it is:\n\n${goal.objective}`)
    }
    if (kind === "x") {
      yield* run(sessionID, "goal", "clear").pipe(Effect.ignore)
      return yield* edit(update.message, "The goal is removed.")
    }
  })

  const permission = Effect.fnUntraced(function* (request: PermissionEvent.Request) {
    const link = yield* deps.link
    const session = link && (yield* topLevel(request.sessionID))
    if (!session) return
    const resources = request.resources.map((x) => TelegramFormat.cut(x, 1_000))
    const shown = resources.slice(0, 5)
    const more = resources.length - shown.length
    const isCut = more > 0 || request.resources.some((x, index) => x !== resources[index])
    const text = [
      link.session !== session.id && `💬 From another chat: ${name(session)}`,
      `🔐 HitTab wants to ${TelegramFormat.action(request.action)}:`,
      shown.join("\n"),
      request.message,
      // Nobody should allow what they can't read.
      isCut && `This is cut short${more > 0 ? `, and ${more} more are left out` : ""}. Read all of it on your computer.`,
      `${name(session)} · ${folder(session.location.directory)}`,
    ]
      .filter(Boolean)
      .join("\n\n")
    const item: Asking = { sessionID: request.sessionID, text }
    asking.set(request.id, item)
    if (link.session !== session.id) yield* Effect.sleep(HEAD_START)
    if (!asking.has(request.id)) return
    const message = yield* say(text, {
      session: session.id,
      buttons: [
        [
          { text: "✅ Allow", data: `p|once|${request.id}` },
          { text: "❌ Don't allow", data: `p|reject|${request.id}` },
        ],
        ...(request.save?.length ? [[{ text: "Always allow this", data: `p|always|${request.id}` }]] : []),
      ],
    })
    if (asking.has(request.id)) item.message = message
    else if (message !== undefined) yield* edit(message, `${text}\n\nAnswered on the computer.`)
  })

  const question = Effect.fnUntraced(function* (form: Form.Info) {
    const sessionID = Option.getOrUndefined(decodeSession(form.sessionID))
    const link = yield* deps.link
    const session = link && sessionID && (yield* topLevel(sessionID))
    if (!session) return
    const key = String(++forms)
    const item: Asked = { form, sessionID, answer: {}, picked: new Set(), index: 0, ...(link.session !== session.id && { other: name(session) }) }
    asked.set(key, item)
    if (link.session !== session.id) yield* Effect.sleep(HEAD_START)
    if (asked.has(key)) yield* showForm(key, item)
  })

  const answeredElsewhere = Effect.fnUntraced(function* (requestID: string) {
    const item = asking.get(requestID)
    asking.delete(requestID)
    if (item?.message !== undefined) yield* edit(item.message, `${item.text}\n\nAnswered on the computer.`)
  })

  const formElsewhere = Effect.fnUntraced(function* (id: string) {
    for (const [key, item] of asked) {
      if (item.form.id !== id) continue
      asked.delete(key)
      if (item.message !== undefined) yield* edit(item.message, `${formText(item)}\n\nAnswered on the computer.`)
    }
  })

  /** Nobody wrote anything: a command left in the background ended, and the AI answers to that. */
  const isLate = Effect.fnUntraced(function* (sessionID: Session.ID) {
    const latest = yield* sessions
      .messages({ sessionID, order: "desc", limit: 50 })
      .pipe(Effect.orElseSucceed(() => []))
    const from = latest.findIndex((x) => x.type !== "idle")
    const before = latest.findIndex((x, index) => index > from && x.type === "idle")
    if (from < 0 || before < 0) return false
    const causes = latest.slice(from, before).filter((x) => x.type === "user" || x.type === "synthetic")
    return causes.length > 0 && causes.every((x) => x.type === "synthetic" && x.metadata?.source === "shell")
  })

  const finished = Effect.fnUntraced(function* (
    sessionID: Session.ID,
    error: string | undefined,
    ran: boolean,
    since: number | undefined,
  ) {
    const link = yield* deps.link
    const session = link && (yield* get(sessionID))
    if (!session || session.parentID) return
    // A helper's report starts another turn, so this one isn't the last.
    const running = yield* SessionBackground.outstanding(deps.jobs, { get }, sessionID, yield* sessions.active)
    if (!error && running.some((job) => job.kind === "subagent" && job.sessionID === sessionID)) return
    yield* settlePicture(sessionID)
    yield* settleWorking(sessionID)
    const now = Date.now()
    if (link.session !== sessionID) return
    const goal = yield* goalOf(session)
    const changed = goal && goal.updatedAt >= (since ?? now) ? goal : undefined
    const again = error && goal?.status === "active" ? goal.retryAt : undefined
    if (again !== undefined && retrying.has(sessionID)) return
    if (again === undefined) retrying.delete(sessionID)
    if (again !== undefined) retrying.add(sessionID)
    const footer = [
      error && `❗ It stopped: ${error}`,
      again !== undefined &&
        `⏳ The goal isn't lost. HitTab tries again by itself in ${TelegramLive.time(Math.max(again - now, 10_000))}, and goes on as soon as the AI answers.`,
      changed?.status === "complete" && `🎯 Goal done: ${changed.reason ?? changed.objective}`,
      changed?.status === "paused" &&
        (error ? "⏸ The goal waits until you press Resume." : `⏸ Goal paused: ${changed.reason ?? changed.objective}`),
    ].filter(Boolean)
    const buttons = [
      ...(error || changed?.status === "paused"
        ? [
            [
              { text: again === undefined ? "▶️ Resume" : "▶️ Try now", data: `r|${sessionID}` },
              { text: "🤖 Switch AI", data: `w|${sessionID}${error ? "|go" : ""}` },
            ],
          ]
        : []),
    ]
    const extra = { session: sessionID, ...(buttons.length > 0 && { buttons }) }
    const text = ran ? yield* lastAnswer(sessionID) : ""
    if (text && (yield* isLate(sessionID)))
      yield* say("🔔 A command that was still running in the background has ended, so HitTab adds this:", { session: sessionID })
    if (text) yield* tell(text, footer.length > 0 ? { session: sessionID } : extra)
    if (text) yield* showNamed(session, text)
    yield* showChanges(sessionID)
    if (footer.length > 0 || !text) yield* say(footer.join("\n\n") || "✅ Done.", extra)
  })

  const quietly = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.ignoreCause({ log: "Warn", message: "Failed to write to Telegram" }), Effect.forkIn(deps.scope))

  const watch = deps.bus
    .subscribe([
      PermissionEvent.Event.Asked,
      PermissionEvent.Event.Replied,
      Form.Event.Created,
      Form.Event.Replied,
      Form.Event.Cancelled,
      SessionEvent.Step.Started,
      SessionEvent.Text.Ended,
      SessionEvent.Reasoning.Started,
      SessionEvent.Tool.Input.Started,
      SessionEvent.Tool.Called,
      SessionEvent.Tool.Progress,
      SessionEvent.Tool.Success,
      SessionEvent.RetryScheduled,
      SessionEvent.Execution.Started,
      SessionEvent.Execution.Succeeded,
      SessionEvent.Execution.Failed,
      SessionEvent.Execution.Interrupted,
    ])
    .pipe(
      Stream.runForEach((event) => {
        if (event.type === "permission.asked") return quietly(permission(event.data))
        if (event.type === "permission.replied") return quietly(answeredElsewhere(event.data.requestID))
        if (event.type === "form.created")
          return event.data.form.metadata?.kind === "question" ? quietly(question(event.data.form)) : Effect.void
        if (event.type === "form.replied" || event.type === "form.cancelled") return quietly(formElsewhere(event.data.id))
        const sessionID = event.data.sessionID
        const isAnswer =
          event.type === "session.reasoning.started" ||
          event.type === "session.tool.input.started" ||
          event.type === "session.text.ended"
        if (isAnswer && retrying.delete(sessionID)) return quietly(showStarted(sessionID))
        if (event.type === "session.step.started")
          return doing(sessionID, (state) => {
            state.steps++
            return TelegramLive.thinking(state.since + state.steps)
          }).pipe(
            Effect.andThen(working.has(sessionID) ? quietly(showPlan(sessionID)) : Effect.void),
            Effect.andThen(Effect.sync(() => void stepped.add(sessionID))),
          )
        if (event.type === "session.reasoning.started")
          return doing(sessionID, (state) => TelegramLive.thinking(state.since + state.steps))
        if (event.type === "session.text.ended")
          return doing(sessionID, (state) => void (state.said = event.data.text.trim() || state.said))
        if (event.type === "session.tool.input.started")
          return doing(sessionID, (state) => {
            state.calls.set(event.data.id, event.data.name)
            return TelegramLive.step(event.data.name)
          })
        if (event.type === "session.tool.called")
          return doing(sessionID, (state) => {
            const name = state.calls.get(event.data.id)
            state.calls.delete(event.data.id)
            const plan = name === "todowrite" ? TelegramLive.plan(event.data.input) : undefined
            if (plan) state.plan = { ...plan, intro: plan.intro ?? state.plan.intro, goal: state.plan.goal }
            if (name === "execute" && event.data.input.description) named.set(sessionID, event.data.id)
            return name && TelegramLive.step(name, event.data.input)
          }, true)
        if (event.type === "session.tool.success") {
          const picture = event.data.content.findLast((x) => x.type === "file" && PICTURE_TYPES.has(x.mime))
          return picture?.type === "file" ? looked(sessionID, picture.uri, picture.mime).pipe(Effect.ignoreCause) : Effect.void
        }
        if (event.type === "session.tool.progress")
          return named.get(sessionID) === event.data.id
            ? Effect.void
            : doing(sessionID, () => TelegramLive.inner(event.data.metadata))
        if (event.type === "session.retry.scheduled")
          return quietly(waiting(sessionID, event.data.attempt, event.data.at, SessionTrouble.words(event.data.error)))
        if (event.type === "session.execution.started")
          return Effect.sync(() => void started.set(sessionID, DateTime.toEpochMillis(DateTime.makeUnsafe(event.created)))).pipe(
            Effect.andThen(quietly(showStarted(sessionID))),
          )
        const since = started.get(sessionID)
        started.delete(sessionID)
        named.delete(sessionID)
        stuck.delete(sessionID)
        const ran = stepped.delete(sessionID)
        // Whoever was asked can't be answered once the work ended.
        const stale = [...asking].filter(([, item]) => item.sessionID === sessionID).map(([id]) => id)
        const settle = Effect.forEach(stale, answeredElsewhere, { discard: true })
        const wasRefused = refused.delete(sessionID)
        if (event.type === "session.execution.interrupted")
          return quietly(
            settle.pipe(
              Effect.andThen(settlePicture(sessionID)),
              Effect.andThen(settleWorking(sessionID)),
              Effect.andThen(wasRefused ? sessions.inbox(sessionID) : Effect.succeed([])),
              Effect.flatMap((left) => (left.length > 0 ? sessions.resume(sessionID) : Effect.void)),
            ),
          )
        const error = event.type === "session.execution.failed" ? SessionTrouble.words(event.data.error) : undefined
        if (!error && !ran) return quietly(settle.pipe(Effect.andThen(settleWorking(sessionID))))
        return quietly(settle.pipe(Effect.andThen(finished(sessionID, error, ran, since))))
      }),
      Effect.raceFirst(
        showPictures.pipe(
          Effect.andThen(refresh),
          Effect.repeat(Schedule.spaced("3 seconds")),
          Effect.andThen(Effect.never),
        ),
      ),
    )

  return {
    watch,
    news,
    /** Does what the person wrote or tapped. */
    handle: (update: TelegramRelay.Update) =>
      Effect.suspend(() => (update.type === "tap" ? tap(update) : message(update))).pipe(
        Effect.timeout("90 seconds"),
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to handle a Telegram message", { cause }).pipe(
            Effect.andThen(say(FALLBACK)),
            Effect.asVoid,
          ),
        ),
      ),
  }
}
