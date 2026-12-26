import { expect, test } from "bun:test"
import type { LanguageModelV3Prompt, LanguageModelV3StreamPart } from "@ai-sdk/provider"
import type { KnownAgents } from "@hittab/core/plugin/provider/acp-agent/known"
import { AgentSessions } from "@hittab/core/plugin/provider/acp-agent/sessions"
import path from "node:path"

const agent: KnownAgents.Agent = { id: "fake", name: "Fake", program: "fake", args: [], login: "fake login" }
const other: KnownAgents.Agent = { ...agent, id: "other", name: "Other" }

function chat(
  options: {
    allow?: boolean
    start?: boolean
    answer?: (signal: AbortSignal) => Promise<boolean>
    env?: Record<string, string>
  } = {},
) {
  const asked: AgentSessions.Permission[] = []
  const sessions = AgentSessions.make({
    command: () => ({ file: process.execPath, args: [path.join(import.meta.dir, "fake-agent.ts")], env: options.env }),
    directory: import.meta.dir,
    start: async () => options.start ?? true,
    allow: async (permission, signal) => {
      asked.push(permission)
      return options.answer?.(signal) ?? options.allow ?? true
    },
  })
  const prompt: LanguageModelV3Prompt = [{ role: "system", content: "HitTab's own rules" }]
  return {
    asked,
    prompt,
    sessions,
    /** Sends a message, and keeps the answer in the chat as HitTab does. */
    async say(text: string, input: { planning?: boolean; signal?: AbortSignal; agent?: KnownAgents.Agent } = {}) {
      prompt.push({ role: "user", content: [{ type: "text", text }] })
      const parts: LanguageModelV3StreamPart[] = []
      await sessions.run(input.agent ?? agent, {
        sessionID: "ses_1",
        planning: input.planning ?? false,
        prompt,
        signal: input.signal ?? new AbortController().signal,
        emit: (part) => parts.push(part),
      })
      const said = parts.flatMap((part) => (part.type === "text-delta" ? [part.delta] : [])).join("")
      const end = parts.find((part) => part.type === "text-end")
      prompt.push({
        role: "assistant",
        content: [{ type: "text", text: said, providerOptions: end?.providerMetadata }],
      })
      return { parts, said }
    },
    [Symbol.dispose]: () => sessions.close(),
  }
}

test("an agent hears each message once, and keeps its own memory of the chat", async () => {
  using t = chat()
  const first = await t.say("hello")
  expect(first.said).toBe("auto|hello")
  expect(first.parts.at(-1)).toMatchObject({
    type: "finish",
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
  })
  expect((await t.say("again")).said).toBe("auto|again")
})

test("a new agent is told what was said before it joined, and so is one after the chat was taken back", async () => {
  using t = chat()
  await t.say("hello")
  const joined = await t.say("go on", { agent: other })
  expect(joined.said).toContain("User: hello\n\nAssistant: auto|hello")
  expect(joined.said).toEndWith("go on")
  expect(joined.said).not.toContain("HitTab's own rules")
  await t.say("more", { agent: other })
  // Taking back the last question and answer.
  t.prompt.splice(-2)
  const back = await t.say("instead", { agent: other })
  expect(back.said).toContain("<earlier>")
  expect(back.said).not.toContain("more")
})

test("what an agent asks leave for is decided by HitTab, for that one time", async () => {
  using t = chat()
  const { parts, said } = await t.say("change it")
  expect(said).toBe("chose yes")
  expect(t.asked).toMatchObject([{ sessionID: "ses_1", kind: "edit", title: "Edit a.txt", paths: ["a.txt"] }])
  expect(parts.filter((part) => part.type.startsWith("tool"))).toMatchObject([
    {
      type: "tool-call",
      toolName: "agent_edit",
      input: '{"description":"Edit a.txt"}',
      providerExecuted: true,
    },
    { type: "tool-result", toolCallId: "t1", result: "Changed a.txt", isError: false },
  ])
  using refused = chat({ allow: false })
  expect((await refused.say("change it")).said).toBe("chose no")
})

test("planning uses the agent's read-only way of working, and never allows a change", async () => {
  using t = chat()
  expect((await t.say("look", { planning: true })).said).toMatch(/^read-only\|look\n\nOnly plan this/)
  expect((await t.say("change it", { planning: true })).said).toBe("chose no")
  expect(t.asked).toEqual([])
  expect((await t.say("now do it")).said).toBe("auto|now do it")
})

test("stopping ends the answer, and the agent goes on with the next message", async () => {
  using t = chat()
  await t.say("hello")
  const stop = new AbortController()
  const waiting = t.say("wait", { signal: stop.signal })
  setTimeout(() => stop.abort(), 200)
  expect((await waiting).said).toBe("waiting")
  expect((await t.say("next")).said).toBe("auto|next")
})

test("stopping while an agent waits for leave takes the question back", async () => {
  const stop = new AbortController()
  using t = chat({
    answer: (signal) => {
      setTimeout(() => stop.abort(), 50)
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }))
    },
  })
  await t.say("change it", { signal: stop.signal })
  expect(t.asked).toHaveLength(1)
})

test("problems say what to do", async () => {
  using t = chat()
  await expect(t.say("crash")).rejects.toThrow("Fake: It stopped with code 3. out of luck")
  using out = chat({ env: { FAKE_SIGNED_OUT: "1" } })
  await expect(out.say("hello")).rejects.toThrow('Fake isn\'t signed in. Open a terminal, run "fake login"')
  // Some agents have to be told to use the sign-in they already have.
  const told = await out.say("hello", { agent: { ...agent, saved: ["key", "saved"] } })
  expect(told.said).toEndWith("hello")
  using no = chat({ start: false })
  await expect(no.say("hello")).rejects.toThrow("Fake wasn't started, because you didn't allow it.")
})
