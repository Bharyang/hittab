import { expect, test } from "bun:test"
import { TelegramFormat } from "@hittab/core/telegram/format"
import { TelegramLive } from "@hittab/core/telegram/live"

test("says each step in plain words, and never shows a command itself", () => {
  expect(TelegramLive.step("read", { path: "C:\\work\\src\\parser.ts" })).toBe("📖 Reading the project…")
  expect(TelegramLive.step("shell", { command: "login --password hunter2", description: "Sign in" })).toBe("⚙️ Sign in")
  expect(TelegramLive.step("shell", { command: "login --password hunter2" })).not.toContain("hunter2")
  expect(TelegramLive.step("execute", { code: "login('hunter2')", description: "Find the slowest pages" })).toBe(
    "⚙️ Find the slowest pages",
  )
  expect(TelegramLive.step("execute", { code: "login('hunter2')" })).toBe("⚙️ Working on it…")
  expect(TelegramLive.step("webfetch", { url: "https://example.com/?token=secret" })).toBe("🌍 Opening example.com")
  expect(
    TelegramLive.inner({ toolCalls: [{ tool: "read", status: "completed" }, { tool: "edit", status: "running", input: { path: "a/b.ts" } }] }),
  ).toBe("✏️ Making the changes…")
  expect(TelegramLive.inner({})).toBeUndefined()
  expect(
    TelegramLive.inner({ toolCalls: [{ tool: "browser.tabs.open", status: "running", input: { url: "http://localhost:5173/menu" } }] }),
  ).toBe("🌍 Opening localhost")
  expect(TelegramLive.step("browser_wait", { text: "Ready" })).toBe("🌍 Using the browser…")
  expect(TelegramLive.step("computer", { action: "click" })).toBe("🖥 Using your computer…")
  expect(TelegramLive.step("github.create_issue")).toBe("🔧 Using github create issue")
})

test("the message only changes when there is news", () => {
  const state: TelegramLive.State = {
    folder: "shop", since: 0, message: 1, shown: "", now: "✏️ Editing a.ts", at: 0, past: [], waiting: 0, said: "The total is wrong, fixing it.",
    plan: { done: [], left: [] }, steps: 2, calls: new Map(),
  }
  expect(TelegramLive.render(state, 5_000)).toBe("✏️ Editing a.ts\n\n💬 The total is wrong, fixing it.\n\nshop")
  expect(TelegramLive.render(state, 125_000)).toContain("⏱ 2 min")
  expect(TelegramLive.render(state, 121_000)).toBe(TelegramLive.render(state, 179_000))
})

test("keeps the last steps in view, without thinking or half-known ones", () => {
  const state: TelegramLive.State = {
    folder: "shop", since: 0, message: 1, shown: "", now: "🧠 Thinking it through", at: 0, past: [], waiting: 0, said: "",
    plan: { done: [], left: [] }, steps: 0, calls: new Map(),
  }
  TelegramLive.advance(state, TelegramLive.step("shell"), 1)
  TelegramLive.advance(state, "⚙️ Run the tests", 2, true)
  TelegramLive.advance(state, "🧠 Connecting the dots", 3)
  TelegramLive.advance(state, "✏️ Editing…", 4)
  TelegramLive.advance(state, "✏️ Editing a.ts", 5, true)
  TelegramLive.advance(state, "📖 Reading b.ts", 6)
  expect(TelegramLive.render(state, 7)).toBe(
    "✓ Run the tests\n✓ Editing a.ts\n\n📖 Reading b.ts\n\nshop",
  )
})

test("tells the goal, what is done and what is left instead of single steps", () => {
  const plan = TelegramLive.plan({
    intro: "I'll let customers pay and send them receipts.",
    todos: [
      { content: "Customers can log in", status: "completed" },
      { content: "Customers can pay", status: "in_progress" },
      { content: "Send receipts", status: "pending" },
    ],
  })!
  const state: TelegramLive.State = {
    folder: "shop", since: 0, message: 1, shown: "", now: "⚙️ Check that payment works", at: 0, past: ["Earlier step"], waiting: 2, said: "",
    plan: { ...plan, goal: "Open the shop" }, steps: 0, calls: new Map(),
  }
  expect(TelegramLive.render(state, 7)).toBe(
    "🎯 Goal: Open the shop\n\n✅ Done\n• Customers can log in\n\n🔨 Now: Customers can pay\n\n⬜ Still to do\n• Send receipts\n\n⚙️ Check that payment works\n\n📥 2 waiting · shop",
  )
  // Without a goal, the AI's own words say what the steps are for.
  expect(TelegramLive.render({ ...state, plan }, 7)).toStartWith("🗒 I'll let customers pay and send them receipts.\n\n✅ Done")
})

test("a diff's fence outlasts the backticks in it", () => {
  const shown = TelegramFormat.diff({ file: "README.md", patch: "--- a\n+++ b\n@@ -1 +1 @@\n-```\n+````", additions: 1, deletions: 1 })
  expect(shown).toContain("`````diff\n@@ -1 +1 @@")
  expect(shown).not.toContain("+++ b")
})
