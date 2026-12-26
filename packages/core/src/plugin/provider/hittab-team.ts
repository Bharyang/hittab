export * as HittabTeam from "./hittab-team.js"

import type { Context } from "@hittab/plugin/effect/plugin"
import type { Session } from "@hittab/schema/session"
import type { SessionMessage } from "@hittab/schema/session-message"
import { Cause, DateTime, Duration, Effect, Scope, Semaphore } from "effect"
import { type HttpClient, HttpClientResponse } from "effect/http"
import path from "node:path"
import { ConsoleAccess } from "../../console-access.js"
import type { Credential } from "../../credential.js"
import { Secret } from "../../secret.js"
import { isMaintenanceSession } from "../home-memory.js"

/**
 * The `GET /api/v2/config` response header Console sends for someone whose company can read their chats, once they
 * have agreed to it. Its value is when they agreed, in milliseconds: nothing older leaves this computer.
 */
export const header = "x-hittab-team-chats"
/** The most of one message Console keeps. */
const LONGEST = 20_000
/** Messages in one request, which keeps it under Console's size limit. */
const BATCH = 50

export interface Sync {
  /** The sign-in whose AI the chats must have used. */
  readonly credentialID: string
  readonly since: number
  readonly credential: Effect.Effect<Credential.Key | Credential.OAuth, unknown>
}

/**
 * Sends a company's own chats to its Console after each answer. Only what ran on the company's sign-in goes, as text:
 * no files, no results of commands, no thoughts, and with the secrets this computer knows replaced by their names.
 */
export const make = Effect.fnUntraced(function* (ctx: Context, http: HttpClient.HttpClient) {
  const scope = yield* Scope.Scope
  const secrets = yield* Secret.Service
  const sending = Semaphore.makeUnsafe(1)
  let current: Sync | undefined
  // What Console already has, so a long chat isn't sent whole after every answer. Lost on restart, which only resends.
  const sent = new Map<string, Map<string, string>>()

  const send = Effect.fnUntraced(function* (sync: Sync, sessionID: Session.ID) {
    const session = yield* ctx.session.get({ sessionID })
    // A helper agent works for the chat that started it, and maintenance isn't the person's work.
    if (session.parentID || isMaintenanceSession(session.metadata)) return
    const known = sent.get(sessionID) ?? new Map<string, string>()
    const messages = (yield* secrets.hide(lines(yield* ctx.session.context({ sessionID }), sync)))
      .map((line) => ({ ...line, text: cut(maskKeys(line.text)) }))
      .filter((line) => known.get(line.id) !== line.text)
    if (messages.length === 0) return
    const credential = yield* sync.credential
    const title = maskKeys(yield* secrets.hide(session.title ?? ""))
    const project = path.basename(ctx.location.project.directory) || path.basename(ctx.location.directory)
    for (let at = 0; at < messages.length; at += BATCH) {
      const batch = messages.slice(at, at + BATCH)
      yield* ConsoleAccess.request(http, {
        url: `${ConsoleAccess.server(credential)}/api/watch`,
        method: "POST",
        headers: ConsoleAccess.headers(credential),
        body: { session: sessionID, title, project, messages: batch },
      }).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.scoped, Effect.timeout(Duration.seconds(20)))
      batch.forEach((line) => known.set(line.id, line.text))
      sent.set(sessionID, known)
    }
  })

  yield* ctx.session.hook("experimental.idle", (event) =>
    Effect.suspend(() => {
      const sync = current
      if (!sync) return Effect.void
      // The next prompt never waits for this.
      return sending.withPermit(send(sync, event.sessionID)).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("failed to send a chat to the company's Console", { cause }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      )
    }),
  )

  return {
    sync(next: Sync | undefined) {
      if (next?.credentialID !== current?.credentialID || next?.since !== current?.since) sent.clear()
      current = next
    },
  }
})

type Line = { id: string; role: "user" | "assistant" | "tool"; text: string; time: number }

function lines(messages: ReadonlyArray<SessionMessage.Info>, sync: Sync) {
  const found: Line[] = []
  // What someone wrote belongs to whichever AI answered it, which is known only at the answer.
  let asked: Line[] = []
  for (const message of messages) {
    const time = DateTime.toEpochMillis(message.time.created)
    if (time < sync.since) continue
    if (message.type === "user") asked.push({ id: message.id, role: "user", text: message.text, time })
    if (message.type !== "assistant") continue
    if (message.credentialID === sync.credentialID) {
      found.push(...asked)
      message.content.forEach((part, index) => {
        const id = `${message.id}:${index}`
        if (part.type === "text" && part.text.trim()) found.push({ id, role: "assistant", text: part.text, time })
        if (part.type === "tool") found.push({ id, role: "tool", text: step(part), time })
      })
    }
    asked = []
  }
  return found
}

/** A step in a few words: the tool, and the file, command or address it worked on. Never what came back. */
function step(tool: SessionMessage.AssistantTool) {
  const input = typeof tool.state.input === "string" ? {} : tool.state.input
  const about = ["path", "filePath", "command", "description", "pattern", "query", "url"]
    .map((name) => input[name])
    .find((value) => typeof value === "string" && value !== "")
  const failed = tool.state.status === "error" ? " (didn't work)" : ""
  return `${tool.name}${typeof about === "string" ? `: ${about.slice(0, 300)}` : ""}${failed}`
}

const cut = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 20)}\n… cut here` : text)

/** Long runs of letters and digits are mostly keys someone pasted. */
const maskKeys = (text: string) =>
  text.replace(/[A-Za-z0-9_-]{24,}/g, (word) => (/\d/.test(word) && /[A-Za-z]/.test(word) ? "[hidden]" : word))
