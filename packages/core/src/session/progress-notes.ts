export * as ProgressNotes from "./progress-notes.js"

import { StreamEvent, type LLMRequest } from "@hittab/ai/effect"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { isRecord } from "@hittab/util/record"
import { Context, Layer, Stream } from "effect"
import type { SessionMessage } from "./message.js"
import type { SessionRunnerModel } from "./runner/model.js"

// Newer Claude models put their longer notes to the user, written between tool calls, in thinking blocks. With
// `display: "summarized"` nothing tells such a note from reasoning. With "updates" only the notes come back with text.
export interface Interface {
  /** Asks for the notes in place of the thinking, on a route known to give them. */
  readonly apply: (resolved: SessionRunnerModel.Resolved) => SessionRunnerModel.Resolved
  /** Records that this route refused to give them. */
  readonly reject: (resolved: SessionRunnerModel.Resolved) => void
}

export class Service extends Context.Service<Service, Interface>()("@hittab/ProgressNotes") {}

const WRITES_NOTES = /(?:^|[./])claude-(?:(?:opus|sonnet)-5[.-][5-9]|fable-5|mythos-5[.-][1-9])(?!\d)/

const givesNotes = (resolved: SessionRunnerModel.Resolved) => {
  const api = resolved.model.api
  if (api.name !== "messages" || typeof api.baseURL !== "string" || !URL.canParse(api.baseURL)) return false
  return ["api.anthropic.com", "hittab.com"].includes(new URL(api.baseURL).hostname) && WRITES_NOTES.test(resolved.model.id)
}

// Per route, as in ThinkingSignature: every Session on the route shares what one of them learned.
const key = (resolved: SessionRunnerModel.Resolved) =>
  `${resolved.ref.providerID}/${resolved.ref.id}/${String(resolved.model.api.baseURL)}`

const layer = Layer.sync(Service, () => {
  const rejected = new Set<string>()
  return Service.of({
    apply: (resolved) => {
      const thinking = resolved.model.options?.native?.thinking
      if (!isRecord(thinking) || thinking.display !== "summarized") return resolved
      if (!givesNotes(resolved) || rejected.has(key(resolved))) return resolved
      const native = { ...resolved.model.options?.native, thinking: { ...thinking, display: "updates" } }
      return { ...resolved, model: { ...resolved.model, options: { ...resolved.model.options, native } } }
    },
    reject: (resolved) => {
      rejected.add(key(resolved))
    },
  })
})

export const node = makeGlobalNode({ service: Service, layer, deps: [] })

/** Whether thinking that comes back with text is a note to the user. */
export const asked = (request: LLMRequest) => {
  const thinking = request.native?.thinking ?? request.model.options?.native?.thinking
  return isRecord(thinking) && thinking.display === "updates"
}

/** Turns each note into a message, so that every client shows it like anything else the AI says. */
export const toMessages: <E, R>(
  events: Stream.Stream<StreamEvent, E, R>,
) => Stream.Stream<StreamEvent, E, R> = Stream.mapAccum(
  (): ReadonlySet<string> => new Set(),
  (notes, event: StreamEvent): readonly [ReadonlySet<string>, ReadonlyArray<StreamEvent>] => {
    if (event.type === "reasoning-delta" && (event.text !== "" || notes.has(event.id))) {
      const { type, ...said } = event
      if (notes.has(event.id)) return [notes, [StreamEvent.textDelta(said)]]
      return [
        new Set([...notes, event.id]),
        [StreamEvent.reasoningEnd({ id: event.id }), StreamEvent.textStart({ id: event.id }), StreamEvent.textDelta(said)],
      ]
    }
    if (event.type === "reasoning-end" && notes.has(event.id)) {
      const { type, ...end } = event
      return [new Set([...notes].filter((id) => id !== event.id)), [StreamEvent.textEnd(end)]]
    }
    return [notes, [event]]
  },
)

/** A note keeps the signature of the thinking block it was, and goes back to the model as that block. */
export const isNote = (text: SessionMessage.AssistantText) =>
  typeof text.native?.signature === "string" && text.native.signature !== ""
