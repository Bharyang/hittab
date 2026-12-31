import { $ } from "bun"
import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { Effect, Fiber, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

type Json = Record<string, any>
type Sent = { method: string; id: number; body: Json }

/** HitTab's website with a phone behind it, and an AI that does what the last message says. */
function outside() {
  const sent: Sent[] = []
  const asked: string[] = []
  /** The model of each request. */
  const answered: string[] = []
  const queue: Json[] = []
  let seq = 0
  /** Telegram numbers what both sides write in one row. */
  let ids = 0
  let linked = false
  let gone = false
  let newest = "1.0.0"
  let release = () => {}
  const relay: Record<string, (body: Json) => Promise<Response> | Response> = {
    link: () => Response.json({ device: "tgd_test", url: "https://t.me/test_bot?start=abc", expires: Date.now() + 600_000 }),
    unlink: () => ((gone = true), Response.json({})),
    file: () => new Response("a note"),
    async poll(body) {
      for (let i = 0; i < 200; i++) {
        if (gone) return Response.json({ status: "gone" }, { status: 410 })
        while (queue[0] && queue[0].seq <= body.after) queue.shift()
        if (queue.length > 0) break
        if (linked && i > 5) break
        await Bun.sleep(10)
      }
      return Response.json({ status: linked ? "linked" : "waiting", person: "Sam", wait: 0, updates: queue })
    },
    send(body) {
      sent.push({ method: body.method, id: ++ids, body: body.body })
      if (body.method === "sendRichMessage" && body.body.rich_message.markdown.includes("unreadable"))
        return Response.json({ ok: false, error_code: 400, description: "can't parse" })
      return Response.json({ ok: true, message: ids })
    },
  }
  const say = (delta: Json, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname.endsWith("/hittab-update.json")) return Response.json({ release: { version: newest } })
      if (pathname.endsWith("/api/telegram/photo")) {
        const replace = Number(request.headers.get("x-picture-replace"))
        sent.push({ method: "photo", id: replace || ++ids, body: { text: Buffer.from(request.headers.get("x-picture-caption")!, "base64").toString(), replace, size: (await request.bytes()).length } })
        return Response.json({ ok: true, message: replace || ids })
      }
      const body = (await request.json().catch(() => ({}))) as Json
      const route = relay[pathname.replace("/console/api/telegram/", "")]
      if (route) return route(body)
      if (!pathname.endsWith("/chat/completions")) return new Response("Not found", { status: 404 })
      const last = body.messages.at(-1)
      const text = typeof last.content === "string" ? last.content : (last.content ?? []).map((x: Json) => x.text ?? "").join("\n")
      const call = (name: string, input: Json) =>
        say({ role: "assistant", tool_calls: [{ index: 0, id: `call_${++seq}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] }) +
        say({}, "tool_calls")
      if (body.tools?.length) asked.push(text)
      if (body.tools?.length) answered.push(body.model)
      const said = JSON.stringify(body.messages)
      if (body.tools?.length && body.model === "chat" && said.includes("a broken AI"))
        return Response.json({ error: { message: "Your credit is used up" } }, { status: 401 })
      if (body.tools?.length && body.model === "chat" && said.includes("a sleeping AI"))
        return Response.json({ error: { message: "Down for a moment" } }, { status: 503, headers: { "x-should-retry": "false" } })
      if (body.tools?.length && body.model === "chat" && said.includes("a busy AI"))
        return Response.json({ error: { message: "Too many requests" } }, { status: 429, headers: { "retry-after": "300" } })
      if (body.tools?.length && text.includes("<background-result")) return new Response(`${say({ role: "assistant", content: "That search ended." })}${say({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
      if (body.tools?.length && last.role === "user" && text.includes("search in the background"))
        return new Response(`${call("shell", { command: "sleep 3", description: "Search", background: true })}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
      if (body.tools?.length && /wait here/i.test(text)) await new Promise<void>((resolve) => (release = resolve))
      const answer =
        !body.tools?.length || last.role === "tool"
          ? say({ role: "assistant", content: last.role === "tool" ? (said.includes("look at the picture") ? "Here: ![shot](shot.png) ![other](../secret.png)" : `Tool said ${text}`) : "A title" }) + say({}, "stop")
          : text.includes("now the reviewer") && said.includes("a sleeping AI")
            ? say({ role: "assistant", content: '{"verdict":"done","reason":"It woke up."}' }) + say({}, "stop")
          : text.includes("change a file")
            ? call("write", { path: "hello.txt", content: "one\ntwo\n" })
          : text.includes("leave a step open")
            ? call("todowrite", { intro: "I'll connect your bank.", todos: [{ content: "Connect the bank", status: "in_progress" }] })
          : text.includes("run a command")
            ? call("shell", { command: "echo from-the-phone", description: "Say hello" })
            : text.includes("look at the picture")
              ? call("read", { path: "shot.png" })
            : text.includes("ask me")
              ? call("question", {
                  questions: [
                    { question: "Which color?", header: "Color", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }] },
                    { question: "Which name?", header: "Name", options: [{ label: "Ann", description: "Short" }] },
                  ],
                })
              : say({ role: "assistant", content: `Did it: ${text.slice(0, 60)}` }) + say({}, "stop")
      return new Response(`${answer}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
    },
  })
  const buttons = (item: Sent | undefined) => (item?.body.reply_markup?.inline_keyboard ?? []).flat() as { text: string; callback_data: string }[]
  const find = (match: (item: Sent) => boolean, from = 0) =>
    Effect.promise(async () => {
      for (let i = 0; i < 1_500; i++) {
        const found = sent.slice(from).find(match)
        if (found) return found
        await Bun.sleep(10)
      }
      throw new Error(`Not sent. Got:\n${sent.slice(from).map((x) => `${x.method} ${JSON.stringify(x.body)}`).join("\n")}\nAI got: ${asked.join(" | ")}`)
    })
  const text = (item: Sent) => String(item.body.text ?? item.body.rich_message?.markdown ?? "")
  return {
    server, sent, asked, answered, text, buttons,
    connect: () => void (linked = true),
    disconnect: () => void (gone = true),
    release: () => release(),
    publish: (version: string) => void (newest = version),
    write: (words: string, extra: Json = {}) => {
      queue.push({ type: "message", seq: ++seq, time: 1, text: words, message: ++ids, ...extra })
      return sent.length
    },
    tap: (item: Sent, label: string) => {
      const button = buttons(item).find((x) => x.text.includes(label))
      if (!button) throw new Error(`No button ${label} in ${JSON.stringify(item.body)}`)
      queue.push({ type: "tap", seq: ++seq, time: 1, data: button.callback_data, query: "q", message: item.id })
      return sent.length
    },
    find,
    shows: (words: string, from = 0) => find((x) => text(x).includes(words), from),
  }
}

const phoneScoped = Effect.acquireRelease(Effect.sync(outside), (x) => Effect.promise(() => x.server.stop(true)))

type Setup = { phone?: ReturnType<typeof outside>; database?: string; version?: string }
const start = Effect.fnUntraced(function* (ready = false, setup: Setup = {}) {
  const phone = setup.phone ?? (yield* phoneScoped)
  const [project, config] = [(yield* tmpdirScoped()).path, (yield* tmpdirScoped()).path]
  // Changes are only kept track of in a git project.
  if (ready) yield* Effect.promise(() => $`git init -q && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m start`.cwd(project).quiet())
  const base = `http://127.0.0.1:${phone.server.port}`
  yield* Effect.promise(() =>
    fs.writeFile(
      path.join(config, "hittab.json"),
      JSON.stringify({
        model: "custom/chat",
        providers: {
          custom: {
            package: "aisdk:@ai-sdk/openai-compatible",
            settings: { apiKey: "secret", baseURL: `${base}/v1` },
            models: Object.fromEntries(
              [["chat", "Test model"], ["backup", "Backup model"], ...Array.from({ length: 14 }, (_, i) => [`extra${i}`, `Extra ${i}`])].map(
                ([id, name]) => [id, { name, capabilities: { tools: true, input: ["text"], output: ["text"] } }],
              ),
            ),
          },
        },
      }),
    ),
  )
  const server = yield* serveRoutes(
    {
      app: { version: setup.version },
      database: { path: setup.database ?? ":memory:" },
      config: { directory: config },
      fs: { filewatcher: false },
      models: { fetch: false },
    },
    [
      httpClient.replace(
        makeGlobalNode({
          service: HttpClient.HttpClient,
          layer: Layer.effect(
            HttpClient.HttpClient,
            HttpClient.HttpClient.pipe(
              Effect.map(HttpClient.mapRequest((x) => HttpClientRequest.setUrl(x, x.url.replace(/https:\/\/(hittab|github)\.com/, base)))),
            ),
          ).pipe(Layer.provide(FetchHttpClient.layer)),
          deps: [],
        }),
      ),
    ],
  )
  yield* server.pluginsLoaded(project)
  const call = (method: string, route: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await server.fetch(`http://hittab.local${route}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : undefined }
    })
  // The project someone last worked in.
  const chat = yield* call("POST", "/api/session", { location: { directory: project } })
  const all = { phone, call, project, chat: chat.body.data.id as string, fetch: server.fetch }
  if (!ready) return all
  yield* call("POST", "/api/experimental/telegram/link")
  const changed = yield* Effect.forkChild(call("GET", "/api/experimental/telegram/changed"), { startImmediately: true })
  phone.connect()
  yield* Fiber.join(changed)
  return all
})

const connected = Effect.fnUntraced(function* (setup?: Setup) {
  const all = yield* start(false, setup)
  yield* all.call("POST", "/api/experimental/telegram/link")
  const changed = yield* Effect.forkChild(all.call("GET", "/api/experimental/telegram/changed"), { startImmediately: true })
  all.phone.connect()
  yield* Fiber.join(changed)
  return all
})

it.live(
  "connects with one link, and disconnects from either side",
  () =>
    Effect.gen(function* () {
      const { phone, call } = yield* start()
      expect((yield* call("GET", "/api/experimental/telegram")).body).toEqual({ data: { status: "off" } })
      expect((yield* call("POST", "/api/experimental/telegram/link")).body.data).toMatchObject({
        status: "waiting",
        url: "https://t.me/test_bot?start=abc",
      })
      const changed = yield* Effect.forkChild(call("GET", "/api/experimental/telegram/changed"), { startImmediately: true })
      phone.connect()
      yield* Fiber.join(changed)
      expect((yield* call("GET", "/api/experimental/telegram")).body.data).toMatchObject({ status: "linked", person: "Sam" })
      const ended = yield* Effect.forkChild(call("GET", "/api/experimental/telegram/changed"), { startImmediately: true })
      phone.disconnect()
      yield* Fiber.join(ended)
      expect((yield* call("GET", "/api/experimental/telegram")).body).toEqual({ data: { status: "off" } })
    }),
  30_000,
)

it.live(
  "does what a message says, and answers",
  () =>
    Effect.gen(function* () {
      const { phone, call } = yield* connected()
      phone.write("Fix the login page")
      const working = yield* phone.shows("On it")
      expect(phone.buttons(working)[0]?.text).toContain("Pause")
      yield* phone.shows("Did it: Fix the login page")
      // A picture or file goes along.
      phone.write("Read this", { file: { id: "f1", name: "note.txt", mime: "text/plain", size: 6 } })
      yield* phone.shows("Did it: Read this")
      // Formatting Telegram can't read is sent as plain words.
      const from = phone.write("an unreadable answer")
      const plain = yield* phone.shows("Did it: an unreadable answer", from)
      expect(["sendRichMessage", "sendMessage"]).toContain(plain.method)
      yield* Effect.promise(async () => {
        for (let i = 0; i < 500 && !phone.sent.slice(from).some((x) => x.method === "sendMessage" && phone.text(x).startsWith("Did it")); i++) await Bun.sleep(10)
      })
      expect(phone.sent.slice(from).some((x) => x.method === "sendMessage" && phone.text(x).startsWith("Did it"))).toBe(true)
      const sessions = yield* call("GET", "/api/session")
      expect(sessions.body.data).toHaveLength(2)
      phone.write("/chats")
      expect(phone.buttons(yield* phone.shows("Your latest chats"))).toHaveLength(2)
    }),
  30_000,
)

it.live(
  "tells what it does, and shows the old and new code of what it changed",
  () =>
    Effect.gen(function* () {
      const { phone, project } = yield* start(true)
      expect(project).toBeTruthy()
      let from = phone.write("wait here a moment")
      const buried = yield* phone.shows("🧠", from)
      // The message moves below what they write meanwhile, and the old one goes.
      const later = phone.write("and this too")
      yield* phone.shows("In line.", later)
      const extra = phone.write("not this after all")
      phone.tap(yield* phone.shows("Number 2 in line.", extra), "Remove")
      yield* phone.shows("Removed.", extra)
      const removed = (id: number) => phone.find((x) => x.method === "deleteMessage" && x.body.message_id === id, from)
      yield* removed(buried.body.message_id ?? buried.id)
      expect(phone.sent.slice(from).some((x) => phone.text(x).includes("Passed on"))).toBe(false)
      phone.release()
      yield* phone.shows("Did it: and this too", later)
      expect(phone.asked.some((x) => x.includes("not this after all"))).toBe(false)
      from = phone.write("change a file")
      const list = yield* phone.shows("1 file changed, +2 −0", from)
      from = phone.tap(list, "hello.txt")
      const diff = phone.text(yield* phone.shows("**hello.txt**", from))
      expect(diff).toContain("+one\n+two")
    }),
  40_000,
)

it.live(
  "asks before a command runs, and takes the answer from the phone or the computer",
  () =>
    Effect.gen(function* () {
      const { phone, call, project } = yield* connected()
      phone.write("/approvals")
      phone.tap(yield* phone.shows("What should HitTab ask"), "Ask me first")
      yield* phone.shows("It asks before it changes files")
      let from = phone.write("run a command")
      const request = yield* phone.shows("HitTab wants to run this command", from)
      expect(phone.text(request)).toContain("echo from-the-phone")
      phone.tap(request, "Allow")
      yield* phone.shows("✅ Allowed once", from)
      expect(phone.text(yield* phone.shows("Tool said", from))).toContain("from-the-phone")

      from = phone.write("run a command again")
      phone.tap(yield* phone.shows("HitTab wants to run this command", from), "Don't allow")
      yield* phone.shows("❌ Not allowed", from)

      from = phone.write("run a command once more")
      yield* phone.shows("HitTab wants to run this command", from)
      const { body } = yield* call("GET", `/api/permission/request?location[directory]=${encodeURIComponent(project)}`)
      const pending = body.data[0]
      expect((yield* call("POST", `/api/session/${pending.sessionID}/permission/${pending.id}/reply`, { decision: "once" })).status).toBeLessThan(300)
      yield* phone.shows("Answered on the computer", from)
    }),
  40_000,
)

it.live(
  "asks the AI's questions with buttons, and takes a written answer",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      const from = phone.write("ask me something")
      phone.tap(yield* phone.shows("Which color?", from), "Blue")
      yield* phone.shows("Which name?", from)
      phone.write("Zoe")
      const answer = phone.text(yield* phone.shows("Tool said", from))
      expect(answer).toContain("Blue")
      expect(answer).toContain("Zoe")
    }),
  30_000,
)

it.live(
  "sets a goal, pauses and resumes",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      let from = phone.write("🎯 Goal")
      yield* phone.shows("What should HitTab keep working on", from)
      from = phone.write("Wait here until the tests pass")
      yield* phone.shows("🎯 Goal set: Wait here", from)
      yield* Effect.promise(async () => {
        for (let i = 0; i < 1_000 && !phone.asked.some((x) => x.includes("Wait here")); i++) await Bun.sleep(10)
      })
      from = phone.write("📊 Status")
      yield* phone.shows("Running now", from)
      from = phone.write("⏸ Pause")
      const paused = yield* phone.shows("⏸ Paused", from)
      from = phone.write("/goal")
      yield* phone.shows("Paused", from)
      const before = phone.asked.length
      from = phone.tap(paused, "Resume")
      yield* phone.shows("On it", from)
      yield* Effect.promise(async () => {
        for (let i = 0; i < 1_000 && phone.asked.length === before; i++) await Bun.sleep(10)
      })
      expect(phone.asked.length).toBeGreaterThan(before)
      from = phone.write("/goal")
      from = phone.tap(yield* phone.shows("Wait here until", from), "Edit goal")
      yield* phone.shows("new words", from)
      from = phone.write("Wait here until all is green")
      yield* phone.shows("✏️ Goal changed: Wait here until all is green", from)
      from = phone.write("/pause")
      yield* phone.shows("⏸ Paused", from)
      from = phone.write("/nonsense")
      yield* phone.shows("There is no /nonsense", from)
    }),
  60_000,
)

it.live(
  "offers another AI when one stops, and carries on with it",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      let from = phone.write("try a broken AI")
      const stopped = yield* phone.shows("It stopped", from)
      expect(phone.buttons(stopped).map((x) => x.text)).toEqual(["▶️ Resume", "🤖 Switch AI"])
      from = phone.tap(stopped, "Switch AI")
      const list = yield* phone.shows("It carries on with the one you tap", from)
      expect(phone.buttons(list)[0]?.text).toBe("✅ Test model")
      // A newer list doesn't change what the buttons of this one stand for.
      from = phone.write("/model extra")
      const others = yield* phone.shows("Choose the AI", from)
      from = phone.tap(others, "More models")
      expect(phone.buttons(yield* phone.find((x) => x.method === "editMessageText" && x.body.message_id === others.id, from))).toHaveLength(3)
      const pages = phone.tap(list, "More models")
      const page = yield* phone.find((x) => x.method === "editMessageText" && x.body.message_id === list.id, pages)
      const shown = [list, { ...page, id: list.id }].find((x) => phone.buttons(x).some((y) => y.text === "Backup model"))!
      from = phone.tap(shown, "Backup model")
      yield* phone.shows("🤖 Backup model carries on", from)
      yield* phone.shows("Did it: Continue where you stopped", from)
      expect(phone.answered.at(-1)).toBe("backup")
    }),
  40_000,
)

it.live(
  "says once that a goal tries again by itself, and goes on with another AI",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      const told = () => phone.sent.filter((x) => phone.text(x).includes("It stopped")).length
      let from = phone.write("/goal Try a sleeping AI")
      const stopped = yield* phone.shows("The goal isn't lost", from)
      expect(phone.text(stopped)).toContain("❗ It stopped: This AI has a problem on its side right now. (Down for a moment)")
      expect(phone.text(stopped)).toContain("tries again by itself in")
      expect(phone.buttons(stopped).map((x) => x.text)).toEqual(["▶️ Try now", "🤖 Switch AI"])
      // Trying in vain again is no news.
      const before = phone.asked.length
      phone.tap(stopped, "Try now")
      yield* Effect.promise(async () => {
        for (let i = 0; i < 1_000 && phone.asked.length === before; i++) await Bun.sleep(10)
      })
      yield* Effect.sleep("1 second")
      expect(phone.asked.length).toBeGreaterThan(before)
      expect(told()).toBe(1)
      from = phone.tap(stopped, "Switch AI")
      const list = yield* phone.shows("It carries on with the one you tap", from)
      const pages = phone.tap(list, "More models")
      const page = yield* phone.find((x) => x.method === "editMessageText" && x.body.message_id === list.id, pages)
      const shown = [list, { ...page, id: list.id }].find((x) => phone.buttons(x).some((y) => y.text === "Backup model"))!
      from = phone.tap(shown, "Backup model")
      yield* phone.shows("🎯 Goal done: It woke up.", from)
      expect(phone.answered.at(-1)).toBe("backup")
      expect(told()).toBe(1)
    }),
  40_000,
)

it.live(
  "tells when the AI keeps it waiting, and switches without waiting",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      let from = phone.write("try a busy AI")
      const waiting = yield* phone.shows("Test model isn't answering", from)
      expect(phone.text(waiting)).toContain("This AI is getting too many requests right now. (Too many requests)")
      expect(phone.text(waiting)).toContain("It tries again in")
      from = phone.tap(waiting, "Switch AI")
      yield* phone.shows("Choose the AI for", from)
      from = phone.write("/model backup")
      from = phone.tap(yield* phone.shows("Choose the AI for", from), "Backup model")
      yield* phone.shows("🤖 Backup model takes over", from)
      yield* phone.shows("Did it: try a busy AI", from)
      expect(phone.answered.at(-1)).toBe("backup")
      expect(phone.sent.filter((x) => phone.text(x).includes("Test model isn't answering"))).toHaveLength(1)
    }),
  40_000,
)

it.live(
  "shows what the AI looks at and the pictures in its answer, unless they are turned off",
  () =>
    Effect.gen(function* () {
      const { phone, project } = yield* connected()
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
      yield* Effect.promise(() => fs.writeFile(path.join(project, "shot.png"), png))
      const outsider = path.join(project, "..", "secret.png")
      yield* Effect.promise(() => fs.writeFile(outsider, png))
      yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(outsider, { force: true })))
      let from = phone.write("look at the picture")
      yield* phone.find((x) => x.method === "photo" && phone.text(x).startsWith("📷"), from)
      yield* phone.find((x) => x.method === "photo" && phone.text(x) === "🖼 shot.png", from)
      from = phone.write("/pictures")
      yield* phone.shows("Pictures are off", from)
      from = phone.write("look at the picture again")
      yield* phone.shows("Here:", from)
      // Its pictures would follow the text, so give them the time before they are turned on again.
      yield* Effect.sleep("500 millis")
      from = phone.write("/pictures")
      yield* phone.shows("Pictures are on", from)
      const photos = phone.sent.filter((x) => x.method === "photo")
      expect(photos.map(phone.text).filter((x) => x.includes("secret"))).toEqual([])
      expect(photos).toHaveLength(2)
    }),
  40_000,
)

it.live(
  "hears only from the chat it is in",
  () =>
    Effect.gen(function* () {
      const { phone, call } = yield* connected()
      const first = phone.write("wait here in the first chat")
      const live = yield* phone.shows("🧠", first)
      yield* Effect.promise(async () => {
        for (let i = 0; i < 1_000 && !phone.asked.some((x) => x.includes("wait here")); i++) await Bun.sleep(10)
      })
      const from = phone.write("/new Fix the second thing")
      yield* phone.find((x) => x.method === "deleteMessage" && x.body.message_id === (live.body.message_id ?? live.id), first)
      yield* phone.shows("Did it: Fix the second thing", from)
      phone.release()
      yield* Effect.promise(async () => {
        for (let i = 0; i < 1_000; i++) {
          if (Object.keys((await Effect.runPromise(call("GET", "/api/session/active"))).body.data).length === 0) break
          await Bun.sleep(10)
        }
        await Bun.sleep(500)
      })
      expect(phone.sent.slice(from).some((x) => phone.text(x).includes("wait here"))).toBe(false)
      // Opening it shows what they missed.
      const list = phone.write("/chats")
      const chats = yield* phone.shows("Your latest chats", list)
      const other = phone.buttons(chats).filter((x) => !x.text.startsWith("✅")).slice(0, 1)
      phone.tap({ ...chats, body: { reply_markup: { inline_keyboard: [other] } } }, "·")
      yield* phone.shows("only this chat writes to you", list)
      yield* phone.shows("Did it: wait here in the first chat", list)
    }),
  40_000,
)

it.live(
  "says why it writes when a command in the background ends",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      const from = phone.write("search in the background")
      yield* phone.shows("Tool said", from)
      yield* phone.shows("🔔 A command that was still running", from)
      yield* phone.shows("That search ended.", from)
      expect(phone.sent.slice(from).filter((x) => phone.text(x).startsWith("🔔"))).toHaveLength(1)
    }),
  40_000,
)

it.live(
  "keeps the AI's report when it is sent back to an open step",
  () =>
    Effect.gen(function* () {
      const { phone } = yield* connected()
      const from = phone.write("leave a step open")
      // On a slow computer, the message about the work shows the same words first.
      const last = phone.text(yield* phone.find((x) => phone.text(x).startsWith("Tool said"), from))
      expect(last).toContain("1 in progress")
      expect(last).toContain("You stopped, but the user still sees")
    }),
  40_000,
)

it.live(
  "tells about a new version once, has the app install it, and says when that is done",
  () =>
    Effect.gen(function* () {
      const [phone, folder] = [yield* phoneScoped, yield* tmpdirScoped()]
      const database = path.join(folder.path, "hittab.db")
      yield* Effect.scoped(
        Effect.gen(function* () {
          const all = yield* connected({ phone, database, version: "1.0.18" })
          const from = phone.write("/update")
          yield* phone.shows("✅ This computer has the newest HitTab, version 1.0.18.", from)
          phone.publish("1.0.19")
          const asked = phone.write("/update")
          const news = yield* phone.shows("HitTab 1.0.19 is out. This computer has 1.0.18.", asked)
          const events = (yield* Effect.promise(() => all.fetch("http://hittab.local/api/event"))).body!.getReader()
          const tapped = phone.tap(news, "Update now")
          yield* phone.shows("⏳ HitTab 1.0.19 is on its way.", tapped)
          yield* Effect.promise(async () => {
            let heard = ""
            while (!heard.includes('"command":"app.update"')) {
              const next = await events.read()
              if (next.done) throw new Error(`The app wasn't asked. It heard:\n${heard}`)
              heard += new TextDecoder().decode(next.value)
            }
            await events.cancel()
          })
        }),
      )
      // Started again without an update, nothing is claimed. The version is news to them, though.
      const again = phone.sent.length
      yield* Effect.scoped(start(false, { phone, database, version: "1.0.18" }).pipe(Effect.andThen(phone.shows("HitTab 1.0.19 is out", again))))
      const updated = phone.sent.length
      yield* start(false, { phone, database, version: "1.0.19" })
      yield* phone.shows("✅ Done. This computer has HitTab 1.0.19 now.", updated)
      expect(phone.sent.slice(again).filter((x) => /is out|Done/.test(phone.text(x)))).toHaveLength(2)
    }),
  60_000,
)
