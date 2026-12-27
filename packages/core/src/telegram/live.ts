export * as TelegramLive from "./live.js"

import path from "node:path"
import { TelegramFormat } from "./format.js"

/** What one chat is doing, as its message in Telegram tells it. */
export interface State {
  readonly folder: string
  readonly since: number
  /** Changes when the message moves below newer ones. */
  message: number
  /** The text Telegram shows. */
  shown: string
  /** What it does now, and since when. */
  now: string
  at: number
  /** The steps before this one, oldest first. */
  past: string[]
  /** Something the person wrote that the AI hasn't read yet. */
  unread: boolean
  /** The last thing the AI said. */
  said: string
  readonly files: Set<string>
  commands: number
  /** The names of calls whose input hasn't come yet. */
  readonly calls: Map<string, string>
}

const THINKING = [
  "🧠 Thinking it through",
  "🧠 Arguing with itself",
  "🧠 Staring at the code until it confesses",
  "🧠 Connecting the dots",
  "🧠 Talking itself out of a rewrite",
  "🧠 Lining up the next move",
]

export const thinking = (turn: number) => THINKING[turn % THINKING.length]!

const text = (value: unknown) => (typeof value === "string" ? value : "")
const file = (input: Readonly<Record<string, unknown>>) => path.basename(text(input.filePath) || text(input.path))
const site = (url: string) => (URL.canParse(url) ? new URL(url).hostname : "")

/** A step in the words of someone watching. A command can hold a password, so only its description is told. */
export function step(tool: string, input: Readonly<Record<string, unknown>> = {}) {
  const say = (words: string, about: string) => (about ? `${words} ${TelegramFormat.line(about, 80)}` : `${words}…`)
  switch (tool) {
    case "read":
      return say("📖 Reading", file(input))
    case "list":
    case "glob":
    case "grep":
      return say("🔎 Looking through the code", input.pattern ? `for ${text(input.pattern)}` : "")
    case "edit":
    case "patch":
      return say("✏️ Editing", file(input))
    case "write":
      return say("📝 Writing", file(input))
    case "shell":
      return say("⚙️", text(input.description) || "Running a command")
    case "execute":
      return "⚙️ Running a script…"
    case "websearch":
      return say("🌍 Searching the web", input.query ? `for ${text(input.query)}` : "")
    case "webfetch":
      return say("🌍 Opening", site(text(input.url)) || "a web page")
    case "subagent":
      return say("🤝 A helper is on it:", text(input.description))
    case "todowrite":
      return "🗒 Updating the plan…"
    case "question":
      return "🙋 Asking you something…"
    default:
      return say("🔧 Using", tool.replaceAll("_", " "))
  }
}

/** The call a script is making right now. */
export function inner(metadata: Readonly<Record<string, unknown>>) {
  const calls: unknown[] = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : []
  const call = calls.findLast(
    (x): x is { tool: string; input?: Record<string, unknown> } =>
      typeof x === "object" && x !== null && "status" in x && x.status === "running" && "tool" in x && typeof x.tool === "string",
  )
  return call && step(call.tool, call.input)
}

const PAST = 3

/** Moves on to a step. The one before stays in view, unless it was only thinking or the same step with less detail. */
export function advance(state: State, now: string, at: number, detail = false) {
  if (now === state.now) return
  const [, done] = state.now.match(/^\S+ (.*[^…])$/) ?? []
  if (done && !detail && !/^(🧠|⏳)/u.test(state.now) && done !== state.past.at(-1))
    state.past = [...state.past, done].slice(-PAST)
  state.now = now
  state.at = at
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`

/** Seconds would change the message all the time, so they round to what a person cares about. */
export function time(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${Math.floor(seconds / 10) * 10}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

export const first = (folder: string) => `🚀 On it, in ${folder}…`

export function render(state: State, now: number) {
  const waited = now - state.at
  return [
    state.unread && "📨 Got your message. It reads it at its next step.",
    state.past.map((x) => `✓ ${x}`).join("\n"),
    `${state.now}${waited >= 20_000 ? ` (${time(waited)})` : ""}`,
    state.said && `💬 ${TelegramFormat.cut(state.said, 600)}`,
    [
      now - state.since >= 10_000 && `⏱ ${time(now - state.since)}`,
      state.files.size > 0 && `${count(state.files.size, "file")} changed`,
      state.commands > 0 && count(state.commands, "command"),
      state.folder,
    ]
      .filter(Boolean)
      .join(" · "),
  ]
    .filter(Boolean)
    .join("\n\n")
}
