// A stand-in for an AI and for the pages it visits, so the app check needs no account and spends nothing.
// 5998 speaks the chat-completions protocol and plays a fixed script; 5999 serves a page that is very slow the first
// time and one that moves.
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

function answer(body) {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name)
  const results = (body.messages ?? []).filter((message) => message.role === "tool")
  if (results.length > 0) log("result", results.length, JSON.stringify(results.at(-1).content).slice(0, 1500))
  if (tools.includes("execute")) {
    const code = browsing[results.length]
    return code ? { tool: "execute", input: { code } } : { text: "BROWSER CHECK DONE" }
  }
  const shell = tools.find((name) => /shell/.test(name))
  if (shell && results.length === 0) return { tool: shell, input: { command: "echo made by the other agent > other-agent.txt" } }
  return { text: shell ? "OTHER AGENT DONE" : "Browser check" }
}

createServer(async (request, response) => {
  let text = ""
  for await (const piece of request) text += piece
  if (request.method !== "POST") return response.writeHead(200, { "content-type": "application/json" }).end(`{"object":"list","data":[{"id":"stand-in","object":"model"}]}`)
  const body = JSON.parse(text)
  const next = answer(body)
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
  send([{ index: 0, delta: { role: "assistant", ...(call ? { tool_calls: [{ index: 0, ...call }] } : { content: next.text }) }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason }])
  send([], { usage })
  response.end("data: [DONE]\n\n")
}).listen(5998, "127.0.0.1")
