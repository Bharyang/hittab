import { expect, test } from "bun:test"
import { TelegramFormat } from "@hittab/core/telegram/format"
import { TelegramLive } from "@hittab/core/telegram/live"

test("says each step in plain words, and never shows a command itself", () => {
  expect(TelegramLive.step("read", { path: "C:\\work\\src\\parser.ts" })).toContain("parser.ts")
  expect(TelegramLive.step("shell", { command: "login --password hunter2", description: "Sign in" })).toBe("⚙️ Sign in")
  expect(TelegramLive.step("shell", { command: "login --password hunter2" })).not.toContain("hunter2")
  expect(TelegramLive.step("webfetch", { url: "https://example.com/?token=secret" })).toBe("🌍 Opening example.com")
  expect(
    TelegramLive.inner({ toolCalls: [{ tool: "read", status: "completed" }, { tool: "edit", status: "running", input: { path: "a/b.ts" } }] }),
  ).toBe("✏️ Editing b.ts")
  expect(TelegramLive.inner({})).toBeUndefined()
})

test("the message only changes when there is news", () => {
  const state: TelegramLive.State = {
    folder: "shop", since: 0, message: 1, shown: "", now: "✏️ Editing a.ts", at: 0, past: [], unread: false, said: "The total is wrong, fixing it.",
    files: new Set(["a.ts"]), commands: 2, calls: new Map(),
  }
  expect(TelegramLive.render(state, 5_000)).toBe("✏️ Editing a.ts\n\n💬 The total is wrong, fixing it.\n\n1 file changed · 2 commands · shop")
  expect(TelegramLive.render(state, 125_000)).toContain("⏱ 2 min")
  expect(TelegramLive.render(state, 121_000)).toBe(TelegramLive.render(state, 179_000))
})

test("keeps the last steps in view, without thinking or half-known ones", () => {
  const state: TelegramLive.State = {
    folder: "shop", since: 0, message: 1, shown: "", now: "🧠 Thinking it through", at: 0, past: [], unread: true, said: "",
    files: new Set(), commands: 0, calls: new Map(),
  }
  TelegramLive.advance(state, TelegramLive.step("shell"), 1)
  TelegramLive.advance(state, "⚙️ Run the tests", 2, true)
  TelegramLive.advance(state, "🧠 Connecting the dots", 3)
  TelegramLive.advance(state, "✏️ Editing…", 4)
  TelegramLive.advance(state, "✏️ Editing a.ts", 5, true)
  TelegramLive.advance(state, "📖 Reading b.ts", 6)
  expect(TelegramLive.render(state, 7)).toBe(
    "📨 Got your message. It reads it at its next step.\n\n✓ Run the tests\n✓ Editing a.ts\n\n📖 Reading b.ts\n\nshop",
  )
})

test("a diff's fence outlasts the backticks in it", () => {
  const shown = TelegramFormat.diff({ file: "README.md", patch: "--- a\n+++ b\n@@ -1 +1 @@\n-```\n+````", additions: 1, deletions: 1 })
  expect(shown).toContain("`````diff\n@@ -1 +1 @@")
  expect(shown).not.toContain("+++ b")
})
