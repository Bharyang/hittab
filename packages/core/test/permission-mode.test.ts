import { describe, expect, test } from "bun:test"
import { PermissionMode } from "@hittab/core/permission/mode"
import { Permission } from "@hittab/core/permission"

const blanket = Permission.Policy.fromRules([{ action: "*", resource: "*", effect: "allow" }])
const none = Permission.Policy.fromRules()
const asks = (mode: Permission.Mode, action: string, resource = "*", saved = none, rules = blanket) =>
  PermissionMode.asks(mode, { action, resources: [resource] }, rules, saved)

describe("PermissionMode.asks", () => {
  test("ask stops for changes, commands and the internet, and not for looking", () => {
    for (const action of ["edit", "shell", "webfetch", "websearch", "external_directory", "canva_create-design"])
      expect(asks("ask", action)).toBe(true)
    for (const action of ["read", "grep", "glob", "question", "subagent", "execute"])
      expect(asks("ask", action)).toBe(false)
  })

  test("careful stops only for what could do harm", () => {
    for (const command of ["bun test", "git status", "git commit -m x", "ls -la", "npm run build", "node script.js"])
      expect([command, asks("careful", "shell", command)]).toEqual([command, false])
    for (const command of [
      "rm -rf dist",
      "Remove-Item -Recurse dist",
      "sudo apt install x",
      "git push origin main",
      "git reset --hard HEAD~1",
      "npm publish",
      "curl https://x.test",
      "bash -c 'echo hi'",
      "psql -c 'DROP TABLE users'",
    ])
      expect([command, asks("careful", "shell", command)]).toEqual([command, true])
    expect(asks("careful", "edit", "src/a.ts")).toBe(false)
    expect(asks("careful", "external_directory", "/other/*")).toBe(true)
    expect(asks("careful", "canva_delete-design")).toBe(true)
  })

  test("careful asks for a command that couldn't be taken apart", () => {
    const input = { action: "shell", resources: ["echo $("], metadata: { reason: "unbalanced" } }
    expect(PermissionMode.asks("careful", input, blanket, none)).toBe(true)
  })

  test("Allow always and a rule naming the resource count as the person's word", () => {
    const saved = Permission.Policy.fromRules([{ action: "shell", resource: "git push *", effect: "allow" }])
    expect(asks("careful", "shell", "git push origin", saved)).toBe(false)
    const named = Permission.Policy.fromRules(
      [{ action: "*", resource: "*", effect: "allow" }],
      [{ action: "edit", resource: "docs/*", effect: "allow" }],
    )
    expect(asks("ask", "edit", "docs/a.md", none, named)).toBe(false)
    expect(asks("ask", "edit", "src/a.ts", none, named)).toBe(true)
  })

  test("full never asks", () => expect(asks("full", "shell", "rm -rf /")).toBe(false))
})
