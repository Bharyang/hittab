export * as AgentSessions from "./sessions.js"

import type { LanguageModelV3Prompt, LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { isRecord } from "@hittab/util/record"
import { AgentConnection } from "./connection.js"
import { ConvertAgentStream } from "./convert.js"
import type { KnownAgents } from "./known.js"

/** An agent nobody wrote to for this long is stopped. The next message starts it again. */
const IDLE_MS = 10 * 60_000
/** Starting can include npm downloading the bridge. */
const START_MS = 3 * 60_000
/** How long a stopped agent gets to finish its answer by itself. */
const STOP_MS = 5_000
const AUTH_REQUIRED = -32000
/** What of an earlier conversation a new agent is told. The newest part is the most useful. */
const MOST_HISTORY = 60_000

export const METADATA = "acp-agent"

export interface Permission {
  readonly sessionID: string
  readonly kind: string
  readonly title: string
  readonly paths: readonly string[]
  readonly command?: string
}
export interface Dependencies {
  readonly command: (agent: KnownAgents.Agent) => Omit<AgentConnection.Command, "cwd"> | undefined
  readonly directory: string
  /** Asks the person where HitTab's rules say so. */
  readonly allow: (permission: Permission, signal: AbortSignal) => Promise<boolean>
  /** Asks before an agent runs in this chat the first time. */
  readonly start: (sessionID: string, agent: KnownAgents.Agent, signal: AbortSignal) => Promise<boolean>
}
export interface Request {
  readonly sessionID: string
  readonly planning: boolean
  readonly prompt: LanguageModelV3Prompt
  readonly signal: AbortSignal
  readonly emit: (part: LanguageModelV3StreamPart) => void
}

type Turn = {
  readonly convert: ReturnType<typeof ConvertAgentStream.make>
  readonly emit: Request["emit"]
  readonly signal: AbortSignal
}
interface Running {
  readonly agent: KnownAgents.Agent
  readonly connection: AgentConnection.Interface
  /** The agent's own name for this conversation. */
  readonly id: string
  readonly modes: { readonly plan: string | undefined; readonly normal: string | undefined }
  readonly box: {
    turn: Turn | undefined
    planning: boolean
    turns: number
    timer: ReturnType<typeof setTimeout> | undefined
  }
}

/** One running agent for each chat that uses one. */
export function make(deps: Dependencies) {
  const running = new Map<string, Running>()

  const stop = (sessionID: string) => {
    const found = running.get(sessionID)
    if (!found) return
    running.delete(sessionID)
    clearTimeout(found.box.timer)
    found.connection.close()
  }

  async function start(sessionID: string, agent: KnownAgents.Agent, signal: AbortSignal): Promise<Running> {
    const command = deps.command(agent)
    if (!command) throw new Error(`${agent.name} isn't installed on this computer any more.`)
    if (!(await deps.start(sessionID, agent, signal)))
      throw new Error(`${agent.name} wasn't started, because you didn't allow it.`)
    const box: Running["box"] = { turn: undefined, planning: false, turns: 0, timer: undefined }
    const connection = AgentConnection.open(
      { ...command, cwd: deps.directory },
      {
        update: (params) => {
          const turn = box.turn
          if (!turn || !isRecord(params) || !isRecord(params.update)) return
          turn.convert.update(params.update).forEach(turn.emit)
        },
        answer: (method, params) => {
          if (method !== "session/request_permission" || !isRecord(params)) return undefined
          return permit(sessionID, params, box)
        },
      },
    )
    const giveUp = setTimeout(() => connection.close(), START_MS)
    const abort = () => connection.close()
    signal.addEventListener("abort", abort, { once: true })
    try {
      // It gets no way to read or write files through HitTab: it has its own, and asks before it uses them.
      const hello = await connection.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "hittab", title: "HitTab", version: "1" },
      })
      const offered = (isRecord(hello) && Array.isArray(hello.authMethods) ? hello.authMethods : []).filter(isRecord)
      const saved = agent.saved?.find((id) => offered.some((method) => method.id === id))
      if (saved) await connection.request("authenticate", { methodId: saved, _meta: { headless: true } })
      const session = await connection.request("session/new", { cwd: deps.directory, mcpServers: [] })
      if (!isRecord(session) || typeof session.sessionId !== "string")
        throw new Error("It didn't start a conversation.")
      const modes = isRecord(session.modes) ? session.modes : {}
      const ids = (Array.isArray(modes.availableModes) ? modes.availableModes : []).flatMap((mode) =>
        isRecord(mode) && typeof mode.id === "string" ? [mode.id] : [],
      )
      return {
        agent,
        connection,
        box,
        id: session.sessionId,
        modes: {
          plan: ids.find((id) => /plan|read-?only/i.test(id)),
          normal: typeof modes.currentModeId === "string" ? modes.currentModeId : undefined,
        },
      }
    } catch (error) {
      connection.close()
      throw explain(agent, error)
    } finally {
      clearTimeout(giveUp)
      signal.removeEventListener("abort", abort)
    }
  }

  async function permit(sessionID: string, params: Record<string, unknown>, box: Running["box"]) {
    const signal = box.turn?.signal
    const cancelled = { outcome: { outcome: "cancelled" } }
    if (!signal || signal.aborted) return cancelled
    const options = (Array.isArray(params.options) ? params.options : []).filter(isRecord)
    // Only ever this once: HitTab's own rules remember what is allowed for longer.
    const pick = (...kinds: string[]) =>
      kinds.map((kind) => options.find((option) => option.kind === kind)).find((option) => option)
    const call = ConvertAgentStream.describe(isRecord(params.toolCall) ? params.toolCall : {})
    const changes = !["read", "search", "think", "fetch"].includes(call.kind)
    const allowed = !(box.planning && changes) && (await deps.allow({ sessionID, ...call }, signal))
    if (signal.aborted) return cancelled
    const option = allowed ? pick("allow_once") : pick("reject_once", "reject_always")
    return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : cancelled
  }

  async function run(agent: KnownAgents.Agent, request: Request) {
    const { sessionID, signal } = request
    const before = running.get(sessionID)
    clearTimeout(before?.box.timer)
    const heard = before && place(request.prompt, before)
    // Another model answered since, or the chat was taken back: the agent remembers something else than the chat shows.
    const fits = before && !before.connection.closed() && before.agent.id === agent.id && heard !== undefined
    if (before && !fits) stop(sessionID)
    const current = fits ? before : await start(sessionID, agent, signal)
    running.set(sessionID, current)
    const { box, connection, modes } = current
    if (request.planning !== box.planning) {
      const mode = request.planning ? modes.plan : modes.normal
      if (mode && modes.plan)
        await connection.request("session/set_mode", { sessionId: current.id, modeId: mode }).catch(() => {})
      box.planning = request.planning
    }
    const metadata = { [METADATA]: { agent: agent.id, session: current.id, turn: box.turns + 1 } }
    const convert = ConvertAgentStream.make(metadata)
    box.turn = { convert, emit: request.emit, signal }
    const cancel = () => {
      connection.notify("session/cancel", { sessionId: current.id })
      setTimeout(() => {
        if (box.turn?.convert === convert) stop(sessionID)
      }, STOP_MS).unref()
    }
    signal.addEventListener("abort", cancel, { once: true })
    try {
      // It was stopped while the agent started or changed its way of working.
      signal.throwIfAborted()
      const result = await connection.request("session/prompt", {
        sessionId: current.id,
        prompt: [{ type: "text", text: message(request.prompt, fits ? heard : undefined, request.planning) }],
      })
      box.turns++
      const answer = isRecord(result) ? result : {}
      convert.finish(answer.stopReason, answer.usage).forEach(request.emit)
    } catch (error) {
      stop(sessionID)
      throw explain(agent, error)
    } finally {
      box.turn = undefined
      signal.removeEventListener("abort", cancel)
      if (running.get(sessionID) === current) {
        box.timer = setTimeout(() => stop(sessionID), IDLE_MS)
        box.timer.unref()
      }
    }
  }

  return { run, stop, close: () => Array.from(running.keys()).forEach(stop) }
}

function explain(agent: KnownAgents.Agent, error: unknown) {
  const why = error instanceof Error ? error.message : String(error)
  if (
    (error instanceof AgentConnection.AgentError && error.code === AUTH_REQUIRED) ||
    /not logged in|log ?in|unauthori[sz]ed|authenticat/i.test(why)
  )
    return new Error(
      `${agent.name} isn't signed in. Open a terminal, run "${agent.login}", then try again. It said: ${why}`,
    )
  return new Error(`${agent.name}: ${why}`)
}

/** Where in the chat this agent's latest answer ends. Undefined when the chat no longer has it. */
function place(prompt: LanguageModelV3Prompt, current: Running) {
  const at = prompt.findLastIndex((item) => item.role === "assistant")
  const item = prompt[at]
  if (item?.role !== "assistant") return current.box.turns === 0 ? 0 : undefined
  const mark = item.content.map((part) => part.providerOptions?.[METADATA]).find((value) => value !== undefined)
  return mark?.session === current.id && mark.turn === current.box.turns ? at + 1 : undefined
}

/** What the agent hasn't heard yet, as text: the whole chat for one that just started. */
function message(prompt: LanguageModelV3Prompt, heard: number | undefined, planning: boolean) {
  const last = prompt.findLastIndex((item) => item.role !== "user") + 1
  const asked = words(prompt.slice(Math.max(heard ?? 0, last)))
  const earlier =
    heard === undefined
      ? words(
          prompt.slice(0, last).filter((item) => item.role !== "system"),
          true,
        )
      : ""
  return [
    earlier &&
      `This chat started before you joined it. What was said so far, for you to know:\n\n<earlier>\n${earlier.slice(-MOST_HISTORY)}\n</earlier>`,
    asked,
    planning &&
      "Only plan this. Read what you need, but don't change any file and don't run anything that changes something.",
  ]
    .filter(Boolean)
    .join("\n\n")
}

function words(prompt: LanguageModelV3Prompt, named = false) {
  return prompt
    .flatMap((item) => {
      if (item.role === "system") return [item.content]
      if (item.role === "tool") return []
      const said = item.content
        .flatMap((part) =>
          part.type === "text"
            ? [part.text]
            : part.type === "file"
              ? [`[Attached file: ${part.filename ?? part.mediaType}]`]
              : [],
        )
        .join("\n")
      return said ? [named ? `${item.role === "user" ? "User" : "Assistant"}: ${said}` : said] : []
    })
    .join("\n\n")
}
