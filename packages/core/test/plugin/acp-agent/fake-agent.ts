// A small coding agent that speaks the protocol. What it is asked decides what it does.
import { createInterface } from "node:readline"

const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
const update = (update: object) => send({ method: "session/update", params: { sessionId: "s1", update } })
const say = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } })
const session = `agent-${process.pid}`
let mode = "auto"
let signedIn = ""
let prompt: number | undefined
let last = ""

process.stdout.write("Welcome to Fake Agent\n")
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  const reply = (result: object) => send({ id: message.id, result })
  if (message.method === "initialize")
    return reply({ protocolVersion: 1, authMethods: [{ id: "browser" }, { id: "saved" }] })
  if (message.method === "authenticate") {
    signedIn = message.params.methodId
    return reply({})
  }
  if (message.method === "session/new") {
    if (process.env.FAKE_SIGNED_OUT && signedIn !== "saved")
      return send({ id: message.id, error: { code: -32000, message: "Authentication required" } })
    return reply({
      sessionId: session,
      modes: { currentModeId: "auto", availableModes: [{ id: "auto" }, { id: "read-only" }] },
    })
  }
  if (message.method === "session/set_mode") {
    mode = message.params.modeId
    return reply({})
  }
  if (message.method === "session/cancel") return send({ id: prompt, result: { stopReason: "cancelled" } })
  if (message.method === "session/prompt") {
    prompt = message.id
    last = message.params.prompt[0].text
    if (last.includes("crash")) {
      process.stderr.write("out of luck\n")
      process.exit(3)
    }
    if (last.includes("wait")) return say("waiting")
    if (!last.includes("change it")) {
      say(`${mode}|${last}`)
      return reply({ stopReason: "end_turn", usage: { inputTokens: 5, outputTokens: 2 } })
    }
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } })
    const toolCall = { toolCallId: "t1", title: "Edit a.txt", kind: "edit", locations: [{ path: "a.txt" }] }
    update({ sessionUpdate: "tool_call", status: "pending", ...toolCall })
    return send({
      id: "ask-1",
      method: "session/request_permission",
      params: {
        sessionId: session,
        toolCall,
        options: [
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "yes", name: "Yes", kind: "allow_once" },
          { optionId: "no", name: "No", kind: "reject_once" },
        ],
      },
    })
  }
  if (message.id !== "ask-1") return
  const chosen = message.result.outcome.optionId
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: chosen === "yes" ? "completed" : "failed",
    content: [{ type: "diff", path: "a.txt", newText: "x" }],
  })
  say(`chose ${chosen}`)
  send({ id: prompt, result: { stopReason: "end_turn" } })
})
