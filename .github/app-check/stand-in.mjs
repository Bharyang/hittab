// A stand-in for an AI and for the pages it visits, so the app check needs no account and spends nothing.
// 5998 speaks the chat-completions protocol and plays a fixed script; 5999 serves a page that is very slow the first
// time and one that moves; 5997 is hittab.com for someone new on a slow connection.
import { createServer } from "node:http"
import { appendFileSync } from "node:fs"

const LOG = process.argv[2]
const SLOW = 70_000
const log = (...words) => appendFileSync(LOG, `${new Date().toISOString()} ${words.join(" ")}\n`)
const attempt = (code) => `try { ${code} } catch (error) { return "FAILED: " + (error?.message ?? error) }`

const browsing = [
  attempt(`return { opened: await tools.browser.tabs.open({ url: "http://127.0.0.1:5999/slow" }) }`),
  ...Array.from({ length: 3 }, () =>
    attempt(`const tabs = await tools.browser.tabs.list({})
const tab = (tabs.tabs ?? tabs)[0]
return { count: (tabs.tabs ?? tabs).length, tab, waited: await tools.browser.wait({ tabID: tab.id, text: "Slow page ready", timeoutMs: 30000 }) }`),
  ),
  attempt(`const tabs = await tools.browser.tabs.list({})
const tab = (tabs.tabs ?? tabs)[0]
await tools.browser.navigate({ tabID: tab.id, url: "http://127.0.0.1:5999/moving" })
await tools.browser.record.start({ tabID: tab.id, durationMs: 20000 })
await tools.browser.wait({ tabID: tab.id, delayMs: 4000 })
return { recorded: await tools.browser.record.stop({ tabID: tab.id }) }`),
]

const pages = {
  "/slow": `<title>Slow</title><h1>Slow page ready</h1>`,
  "/moving": `<title>Moving</title><style>div{width:120px;height:120px;background:#06c;animation:m 1s infinite alternate}@keyframes m{to{transform:translateX(400px)}}</style><h1>Moving</h1><div></div>`,
}
let started = 0
createServer((request, response) => {
  const page = pages[request.url]
  log("page", request.url)
  if (!page) return response.writeHead(404).end()
  if (request.url !== "/slow") return response.writeHead(200, { "content-type": "text/html" }).end(page)
  started ||= Date.now()
  // Like a project that is building: everyone waits until it is up.
  setTimeout(() => response.writeHead(200, { "content-type": "text/html" }).end(page), Math.max(0, started + SLOW - Date.now()))
}).listen(5999, "127.0.0.1")

// The free try takes three seconds to start, and its model three more to be listed.
createServer((request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname
  log("hittab.com", request.method, path)
  const json = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
  if (path === "/console/auth/trial") return setTimeout(() => json(200, { key: "first-minute" }), 3000)
  if (path !== "/console/api/v2/config") return json(404, { error: "Not here" })
  const model = { name: "Free try", capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 100_000, output: 10_000 } }
  const hittab = { name: "HitTab", package: "@hittab/ai/providers/openai-compatible", settings: { baseURL: "http://127.0.0.1:5998/v1" }, models: { try: model } }
  setTimeout(() => json(200, { model: "hittab/try", providers: { hittab } }), 3000)
}).listen(5997, "127.0.0.1")

// Changes files after a prompt, then works on a goal in two rounds, slowly enough to be photographed.
const words = (message) => (typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? ""))
let reviews = 0
function changing(messages) {
  const last = messages.at(-1)
  const all = messages.map(words).join("\n")
  const write = (say, code, key) => ({ text: say, tool: "execute", input: { code: `${code}\nreturn "changed ${key}"` } })
  if (words(last).includes("You are now the reviewer"))
    return reviews++ === 0
      ? { text: '{"verdict":"continue","reason":"The second note is missing.","next_step":"Write the second note."}' }
      : (log("GOAL MET"), { text: '{"verdict":"done","reason":"Both notes are there."}' })
  // A command left running after the answer, then two messages that wait while a slow command runs.
  // A steered message comes with a notice about the command it moved aside, so read everything since the last answer.
  const recent = messages.slice(messages.findLastIndex((message) => message.role === "assistant") + 1).filter((message) => message.role === "user")
  const said = recent.length > 0 ? recent.map(words).join("\n") : words(messages.findLast((message) => message.role === "user"))
  const ran = recent.length === 0
  if (said.includes("Go on with the task")) return (log("CARRIED ON"), { text: "I carried on, and it's done." })
  if (said.includes("Do this first")) return (log("DID FIRST"), { text: "That one came first." })
  if (said.includes("Do this later")) return (log("DID LATER"), { text: "And this one came after it." })
  if (said.includes("Leave a preview running"))
    return ran ? { text: "The preview is running." } : { tool: "shell", input: { command: "sleep 900", background: true } }
  if (said.includes("Take your time")) return ran ? { text: "That took a while." } : { tool: "shell", input: { command: "sleep 25" } }
  if (all.includes("A goal is now active")) {
    if (all.includes("changed second")) return { text: "Both notes are written." }
    if (all.includes("Write the second note")) return write("The first note is there, so now I'm writing the second one.", `await tools.write({ path: "second.txt", content: "two\\n" })`, "second")
    if (all.includes("changed first")) return { text: "The first note is written." }
    return write("I'll write the two notes one by one, starting with the first.", `await tools.write({ path: "first.txt", content: "one\\n" })`, "first")
  }
  if (all.includes("changed greeting")) return (log("CHANGES DONE"), { text: "The greeting now says hello in two languages, and there is a new page for it." })
  return write("I'll make the greeting bilingual and add a page that shows it.", `await tools.edit({ path: "greeting.txt", oldString: "Hello", newString: "Hello\\nNamaste" })
await tools.write({ path: "page.html", content: "<h1>Hello</h1>\\n<p>Namaste</p>\\n" })`, "greeting")
}

function answer(body) {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name)
  const results = (body.messages ?? []).filter((message) => message.role === "tool")
  if (results.length > 0) log("result", results.length, JSON.stringify(results.at(-1).content).slice(0, 1500))
  if (body.model === "try") return { text: "FIRST MESSAGE ANSWERED" }
  if (body.model === "changes" && tools.includes("execute")) return changing(body.messages)
  if (body.model === "changes" && words(body.messages.at(-1)).includes("You are now the reviewer")) return changing(body.messages)
  if (tools.includes("execute")) {
    const code = browsing[results.length]
    return code ? { tool: "execute", input: { code } } : { text: "BROWSER CHECK DONE" }
  }
  const shell = tools.find((name) => /shell/.test(name))
  if (shell && results.length === 0) return { tool: shell, input: { command: "echo made by the other agent > other-agent.txt" } }
  return { text: shell ? "OTHER AGENT DONE" : "Browser check" }
}

// "/down" breaks the AI service and "/empty" uses up the credit there, both until "/up".
const refusals = { "/down": [503, "The AI is down for a moment"], "/empty": [402, "Insufficient Balance"] }
let refusal

createServer(async (request, response) => {
  if (request.url in refusals || request.url === "/up") {
    refusal = refusals[request.url]
    log("service", request.url)
    return response.writeHead(204).end()
  }
  let text = ""
  for await (const piece of request) text += piece
  if (request.method !== "POST") return response.writeHead(200, { "content-type": "application/json" }).end(`{"object":"list","data":[{"id":"stand-in","object":"model"}]}`)
  if (refusal) return (log("REFUSED", refusal[1]), response.writeHead(refusal[0], { "content-type": "application/json" }).end(JSON.stringify({ error: { message: refusal[1] } })))
  const body = JSON.parse(text)
  const next = answer(body)
  if (body.model === "changes" && next.tool) await new Promise((resolve) => setTimeout(resolve, 6000))
  log("asked", request.url, `tools=${(body.tools ?? []).map((tool) => tool.function?.name).join(",").slice(0, 300)}`, "->", next.tool ?? next.text)
  const id = `call_${Date.now()}`
  const call = next.tool && { id, type: "function", function: { name: next.tool, arguments: JSON.stringify(next.input) } }
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  const base = { id, created: 1, model: "stand-in" }
  const finish_reason = call ? "tool_calls" : "stop"
  if (!body.stream)
    return response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, finish_reason, message: { role: "assistant", content: next.text ?? null, ...(call ? { tool_calls: [call] } : {}) } }], usage }),
    )
  response.writeHead(200, { "content-type": "text/event-stream" })
  const send = (choices, more = {}) => response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices, ...more })}\n\n`)
  send([{ index: 0, delta: { role: "assistant", ...(call ? { tool_calls: [{ index: 0, ...call }], ...(next.text ? { content: next.text } : {}) } : { content: next.text }) }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason }])
  send([], { usage })
  response.end("data: [DONE]\n\n")
}).listen(5998, "127.0.0.1")
