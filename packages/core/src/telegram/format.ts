export * as TelegramFormat from "./format.js"

/** Telegram allows 4,096 characters in a plain message and 32,768 in a formatted one. */
export const PLAIN = 4_000
export const RICH = 30_000

const ACTIONS: Readonly<Record<string, string>> = {
  shell: "run this command",
  edit: "change this file",
  read: "read this file",
  webfetch: "open this web page",
  websearch: "search the web for this",
  external_directory: "use this folder outside of the project",
  external_agent: "let another AI app do this",
  computer: "use your computer",
  artifact_publish: "publish this page",
  machine_forward: "connect to this computer",
}

/** What an approval lets HitTab do, to follow "HitTab wants to". */
export const action = (name: string) => ACTIONS[name] ?? `use ${name.replaceAll("_", " ")}`

export const cut = (text: string, most: number) => {
  const letters = Array.from(text)
  return letters.length > most ? `${letters.slice(0, most - 1).join("")}…` : text
}

/** On one line, as buttons and lists show it. */
export const line = (text: string, most = 60) => cut(text.replace(/\s+/g, " ").trim(), most)

/**
 * Telegram fetches the pictures a message names, so an answer that carries one could report to a stranger's website.
 * They become links, which nothing opens by itself.
 */
export const safe = (markdown: string) =>
  markdown.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (_, name: string, url: string) => `[${name || "picture"}](${url})`)

/** The picture files an answer shows, as it names them. */
export const pictures = (markdown: string) =>
  [...markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)>]+?)>?(?:\s+"[^"]*")?\s*\)/g)].flatMap((x) => (x[1] ? [x[1]] : []))

/** Splits a long text between paragraphs, or between lines, or anywhere when it has neither. */
export function split(text: string, most: number): string[] {
  if (text.length <= most) return [text]
  const part = text.slice(0, most)
  const at = [part.lastIndexOf("\n\n"), part.lastIndexOf("\n")].find((x) => x > most / 2) ?? most
  // Half of an emoji shows as a broken letter.
  const end = /[\uD800-\uDBFF]$/.test(text.slice(0, at)) ? at - 1 : at
  return [text.slice(0, end), ...split(text.slice(end).trimStart(), most)]
}

/** A file's name with its folder, short enough for a button. */
export const fileName = (path: string) => {
  const short = path.split(/[\\/]/).slice(-2).join("/")
  const letters = Array.from(short)
  return letters.length > 40 ? `…${letters.slice(-39).join("")}` : short
}

/** The old and new lines of a file. Longer than any run of backticks in it, the fence can't end early. */
export function diff(file: { readonly file: string; readonly patch: string; readonly additions: number; readonly deletions: number }) {
  // The first lines only name the file again.
  const start = file.patch.indexOf("@@")
  const body = start === -1 ? file.patch : file.patch.slice(start)
  const lines = body.split("\n")
  const most = lines.slice(0, 200)
  const fence = "`".repeat(Math.max(3, ...Array.from(body.matchAll(/`+/g), (x) => x[0].length + 1)))
  const isCut = lines.length > most.length || most.join("\n").length > RICH - 500
  return [
    `**${file.file}**  +${file.additions} −${file.deletions}`,
    `${fence}diff\n${cut(most.join("\n"), RICH - 500)}\n${fence}`,
    isCut && "This is only the start. See the rest on your computer.",
  ]
    .filter(Boolean)
    .join("\n\n")
}

const KEYS: Readonly<Record<string, string>> = {
  "➕ New chat": "new",
  "💬 Chats": "chats",
  "🎯 Goal": "goal",
  "📊 Status": "status",
  "⏸ Pause": "pause",
  "▶️ Resume": "resume",
}

/** The command someone sent, by its name or by the button under the message box. */
export function command(text: string) {
  const key = KEYS[text.trim()]
  if (key) return { name: key, text: "" }
  const match = text.match(/^\/([a-z0-9_-]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i)
  return match?.[1] ? { name: match[1].toLowerCase(), text: (match[2] ?? "").trim() } : undefined
}

export const HELP = `Write what you want done, and HitTab does it on your computer. You can send photos and files too.

/new starts a new chat
/chats opens one of your chats
/goal keeps it working until something is done, or changes that goal
/pause pauses the work, /resume carries on
/status shows what is running
/model switches to another AI, also while it works
/pictures turns pictures of its work on or off
/approvals chooses what it asks you about
/update puts the newest HitTab on this computer
/computers switches to another computer
/disconnect disconnects this Telegram

To write to an older chat, reply to one of its messages.`
