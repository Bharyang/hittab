// telegram-test-server.mjs <service.json> <port> <log>: stands in for hittab.com's Telegram part in update-test.yml. It
// connects the app that runs on this machine to a phone, which taps "Update now" as soon as HitTab offers a new version.
// What HitTab says to the phone is written to <log>.
import { appendFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"

const [file, port, log] = process.argv.slice(2)
let messages = 0
let updates = []

const routes = {
  link: () => ({ device: "tgd_test", url: "https://t.me/test_bot?start=test", expires: Date.now() + 600_000 }),
  unlink: () => ({}),
  poll({ after }) {
    updates = updates.filter((update) => update.seq > after)
    return { status: "linked", person: "Sam", wait: 1_000, updates }
  },
  send({ method, body }) {
    const message = ++messages
    appendFileSync(log, `${JSON.stringify({ method, text: body.text ?? body.rich_message?.markdown })}\n`)
    const button = body.reply_markup?.inline_keyboard?.flat().find((item) => item.text.includes("Update now"))
    if (button) updates.push({ type: "tap", seq: message, data: button.callback_data, query: "q", message })
    return { ok: true, message }
  },
}

createServer((request, response) => {
  let body = ""
  request.on("data", (part) => (body += part))
  request.on("end", () => {
    const route = request.url.includes("/api/telegram/") && routes[request.url.split("/").at(-1)]
    response.writeHead(route ? 200 : 404, { "content-type": "application/json" })
    response.end(JSON.stringify(route ? route(JSON.parse(body || "{}")) : {}))
  })
}).listen(Number(port), "127.0.0.1")

async function connect() {
  const service = JSON.parse(await readFile(file, "utf8"))
  const answer = await fetch(`${service.url}/api/experimental/telegram/link`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`hittab:${service.password}`).toString("base64")}` },
    signal: AbortSignal.timeout(5000),
  })
  return answer.ok
}

while (!(await connect().catch(() => false))) await new Promise((next) => setTimeout(next, 1000))
console.log("the app is connected to the phone")
