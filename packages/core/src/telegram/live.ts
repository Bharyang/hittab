export * as TelegramLive from "./live.js"

import { TelegramFormat } from "./format.js"

export interface Plan {
  readonly goal?: string
  /** What the AI said it would do when it wrote its steps. */
  readonly intro?: string
  readonly done: readonly string[]
  readonly now?: string
  readonly left: readonly string[]
}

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
  /** What the work is made of: its task list, or else the goal's parts. */
  plan: Plan
  /** Messages that wait until the work before them is done. */
  waiting: number
  /** The last thing the AI said. */
  said: string
  /** Counts steps, to vary the words while it thinks. */
  steps: number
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
const site = (url: string) => (URL.canParse(url) ? new URL(url).hostname : "")

/** A step in the words of someone watching. A command can hold a password, so only its description is told. */
export function step(tool: string, input: Readonly<Record<string, unknown>> = {}) {
  const say = (words: string, about: string) => (about ? `${words} ${TelegramFormat.line(about, 80)}` : `${words}…`)
  switch (tool) {
    case "read":
      return "📖 Reading the project…"
    case "list":
    case "glob":
    case "grep":
      return "🔎 Looking through the project…"
    case "edit":
    case "patch":
      return "✏️ Making the changes…"
    case "write":
      return "📝 Making something new…"
    case "shell":
    case "execute":
      return text(input.description) ? say("⚙️", text(input.description)) : "⚙️ Working on it…"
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
    case "computer":
      return "🖥 Using your computer…"
  }
  // "browser.tabs.open" in a script, "browser_tabs_open" on its own.
  if (/^browser[._]/.test(tool))
    return site(text(input.url)) ? say("🌍 Opening", site(text(input.url))) : "🌍 Using the browser…"
  return say("🔧 Using", tool.replaceAll(/[._]/g, " "))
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

/** Seconds would change the message all the time, so they round to what a person cares about. */
export function time(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${Math.floor(seconds / 10) * 10}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

export const first = (folder: string) => `🚀 On it, in ${folder}…`

const LISTED = 5

function list(title: string, items: readonly string[], keep: "first" | "last") {
  if (items.length === 0) return ""
  const shown = keep === "last" ? items.slice(-LISTED) : items.slice(0, LISTED)
  const more = items.length - shown.length
  return [
    `${title}${items.length > 1 ? ` (${items.length})` : ""}`,
    ...shown.map((x) => `• ${TelegramFormat.line(x, 120)}`),
    ...(more > 0 ? [`• and ${more} more`] : []),
  ].join("\n")
}

/** The task list of a `todowrite` call. */
export function plan(input: Readonly<Record<string, unknown>>): Plan | undefined {
  const todos = (Array.isArray(input.todos) ? input.todos : []).flatMap((x: unknown) =>
    typeof x === "object" && x !== null && "content" in x && "status" in x && typeof x.content === "string"
      ? [{ content: x.content, status: x.status }]
      : [],
  )
  if (todos.length === 0) return undefined
  const of = (status: string) => todos.flatMap((x) => (x.status === status ? [x.content] : []))
  return { intro: text(input.intro).trim() || undefined, done: of("completed"), now: of("in_progress")[0], left: of("pending") }
}

export function render(state: State, now: number) {
  const waited = now - state.at
  return [
    state.plan.goal
      ? `🎯 Goal: ${TelegramFormat.line(state.plan.goal, 140)}`
      : state.plan.intro && `🗒 ${TelegramFormat.line(state.plan.intro, 200)}`,
    list("✅ Done", state.plan.done, "last"),
    state.plan.now && `🔨 Now: ${TelegramFormat.line(state.plan.now, 160)}`,
    list("⬜ Still to do", state.plan.left, "first"),
    // Without a plan, the last steps are all there is to follow it by.
    state.plan.done.length + state.plan.left.length === 0 && state.past.map((x) => `✓ ${x}`).join("\n"),
    `${state.now}${waited >= 20_000 ? ` (${time(waited)})` : ""}`,
    state.said && `💬 ${TelegramFormat.cut(state.said, 600)}`,
    [
      now - state.since >= 10_000 && `⏱ ${time(now - state.since)}`,
      state.waiting > 0 && `📥 ${state.waiting} waiting`,
      state.folder,
    ]
      .filter(Boolean)
      .join(" · "),
  ]
    .filter(Boolean)
    .join("\n\n")
}
