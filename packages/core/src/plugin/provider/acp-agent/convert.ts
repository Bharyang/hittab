export * as ConvertAgentStream from "./convert.js"

import type { LanguageModelV3StreamPart, LanguageModelV3Usage, SharedV3ProviderMetadata } from "@ai-sdk/provider"
import { isRecord } from "@hittab/util/record"

const MOST_RESULT = 20_000
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

/** What an agent is about to do, or did, in the words HitTab's own tools use. */
export function describe(call: Record<string, unknown>) {
  const raw = isRecord(call.rawInput) ? call.rawInput : {}
  const command = Array.isArray(raw.command)
    ? raw.command.filter((word) => typeof word === "string").join(" ")
    : raw.command
  const paths = [
    ...list(call.locations).map((location) => (isRecord(location) ? text(location.path) : undefined)),
    ...list(call.content).map((part) => (isRecord(part) && part.type === "diff" ? text(part.path) : undefined)),
  ].filter((path) => path !== undefined)
  const title = text(call.title) ?? "Working"
  const kind = text(call.kind) ?? "other"
  return {
    kind,
    title,
    paths: Array.from(new Set(paths)),
    command: text(command) ?? (kind === "execute" ? title : undefined),
  }
}

/** Turns an agent's updates into one answer. Its tools already ran inside it, so they are shown and never run again. */
export function make(metadata: SharedV3ProviderMetadata) {
  let open: { readonly type: "text" | "reasoning"; readonly id: string } | undefined
  let count = 0
  const calls = new Map<string, { readonly name: string; done: boolean }>()

  const close = (): LanguageModelV3StreamPart[] => {
    if (!open) return []
    const { type, id } = open
    open = undefined
    return [{ type: `${type}-end`, id, providerMetadata: metadata }]
  }
  const say = (type: "text" | "reasoning", delta: string): LanguageModelV3StreamPart[] => {
    if (open?.type === type) return [{ type: `${type}-delta`, id: open.id, delta }]
    const parts = close()
    open = { type, id: `${type}-${count++}` }
    return [...parts, { type: `${type}-start`, id: open.id }, { type: `${type}-delta`, id: open.id, delta }]
  }
  const settle = (id: string, result: string, isError: boolean): LanguageModelV3StreamPart[] => {
    const call = calls.get(id)
    if (!call || call.done) return []
    call.done = true
    return [{ type: "tool-result", toolCallId: id, toolName: call.name, result, isError, providerMetadata: metadata }]
  }

  return {
    update(update: Record<string, unknown>): LanguageModelV3StreamPart[] {
      if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") {
        const words = isRecord(update.content) && update.content.type === "text" ? text(update.content.text) : undefined
        return words ? say(update.sessionUpdate === "agent_message_chunk" ? "text" : "reasoning", words) : []
      }
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return []
      const id = text(update.toolCallId)
      if (!id) return []
      const parts: LanguageModelV3StreamPart[] = []
      if (!calls.has(id)) {
        const { kind, title, command } = describe(update)
        const name = `agent_${kind.replace(/[^a-z_]/g, "")}`
        calls.set(id, { name, done: false })
        parts.push(...close(), {
          type: "tool-call",
          toolCallId: id,
          toolName: name,
          input: JSON.stringify({ description: title, ...(command && command !== title ? { command } : {}) }),
          providerExecuted: true,
          providerMetadata: metadata,
        })
      }
      if (update.status === "completed" || update.status === "failed")
        parts.push(...settle(id, output(update), update.status === "failed"))
      return parts
    },
    finish(reason: unknown, usage: unknown): LanguageModelV3StreamPart[] {
      return [
        ...close(),
        ...Array.from(calls.keys()).flatMap((id) => settle(id, "It stopped before this finished.", true)),
        {
          type: "finish",
          finishReason: {
            unified: reason === "max_tokens" ? "length" : reason === "refusal" ? "content-filter" : "stop",
            raw: text(reason),
          },
          usage: toUsage(usage),
          providerMetadata: metadata,
        },
      ]
    },
  }
}

function output(update: Record<string, unknown>) {
  const words = list(update.content).flatMap((part) => {
    if (!isRecord(part)) return []
    if (part.type === "diff") return [`Changed ${text(part.path) ?? "a file"}`]
    return isRecord(part.content) && typeof part.content.text === "string" ? [part.content.text] : []
  })
  const all = words.join("\n") || (typeof update.rawOutput === "string" ? update.rawOutput : "") || "Done"
  return all.length > MOST_RESULT ? `${all.slice(0, MOST_RESULT)}\n… cut here` : all
}

function toUsage(value: unknown): LanguageModelV3Usage {
  const read = (name: string) => (isRecord(value) && typeof value[name] === "number" ? value[name] : undefined)
  return {
    inputTokens: {
      total: read("inputTokens"),
      noCache: undefined,
      cacheRead: read("cachedReadTokens"),
      cacheWrite: read("cachedWriteTokens"),
    },
    outputTokens: { total: read("outputTokens"), reasoning: read("thoughtTokens"), text: undefined },
  }
}
