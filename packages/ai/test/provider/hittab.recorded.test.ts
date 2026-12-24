import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ai } from "../../src/effect.js"
import { hittab } from "../../src/providers/hittab.js"
import { recordedTests } from "../recorded-test.js"
import { generateResponse } from "../lib/response.js"

const provider = hittab({ apiKey: process.env.HITTAB_API_KEY ?? "fixture" })
const recorded = recordedTests({ prefix: "hittab", provider: "hittab", requires: ["HITTAB_API_KEY"] })

// The cheapest model HitTab serves in each language format.
const cases = [
  ["chat-completions", provider.model("deepseek-v4.1-flash")],
  ["responses", provider.model("gpt-5-nano", { api: "responses" })],
  ["messages", provider.model("claude-haiku-5-5", { api: "messages" })],
  ["generate-content", provider.model("gemini-3.5-flash-lite", { api: "generate-content" })],
  ["interactions", provider.model("gemini-3.5-flash-lite", { api: "interactions" })],
] as const

describe("HitTab recorded", () => {
  for (const [api, model] of cases) {
    recorded.effect.with(`answers over ${api}`, { protocol: api, metadata: { model: model.id } }, () =>
      Effect.gen(function* () {
        const response = yield* generateResponse(
          ai.request({ model, prompt: "Reply with exactly one word: hello", maxTokens: 1024 }),
        )
        expect(response.text.toLowerCase()).toContain("hello")
      }),
    )
  }
})
