export * as PermissionMode from "./mode.js"

import { Permission } from "@hittab/schema/permission"
import { PermissionPolicy } from "./policy.js"

/** Actions that only look, talk to the person, or run work whose own actions are checked. No mode asks for them. */
const quiet = new Set([
  "read",
  "glob",
  "grep",
  "question",
  "skill",
  "subagent",
  "todowrite",
  "execute",
  "cancel",
  "classify",
  "turn_on",
])

/** What `careful` also leaves alone. Everything unknown to it, such as a connected app's tools, asks. */
const ordinary = new Set(["edit", "webfetch", "websearch", "computer"])

/**
 * Commands that delete, publish, change the computer or reach another one. This catches the common ones and is no
 * sandbox: a script the project runs can do the same unseen.
 */
const risky = [
  /\b(sudo|doas|runas|su)\b/i,
  /\b(rm|rmdir|rd|del|erase|unlink|shred|dd|mkfs\S*|diskpart|fdisk|remove-item|clear-content|clear-disk)\b/i,
  /\bformat\s+[a-z]:/i,
  /\bfind\b.*\s-(delete|exec\w*)\b/i,
  /\b(chmod|chown|icacls|takeown|reg|regedit|setx|systemctl|sc|launchctl|crontab|schtasks)\b/i,
  /\b(shutdown|reboot|halt|kill|pkill|killall|taskkill|stop-process|stop-service)\b/i,
  /\b(ssh|scp|sftp|rsync|ftp|nc|ncat|telnet)\b/i,
  /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|iex|invoke-expression)\b/i,
  /\bgit\b.*\b(push|clean|filter-branch|filter-repo|rebase)\b/i,
  /\bgit\b.*\b(reset\b.*--hard|checkout\s+(--|\.)|restore|branch\s+-D|stash\s+(drop|clear))/i,
  /\b(npm|pnpm|yarn|bun|cargo|gem|twine|poetry)\b.*\b(publish|unpublish|upload|yank)\b/i,
  /\b(docker|podman)\b.*\b(rm|rmi|prune|push|kill|stop)\b/i,
  /\b(kubectl|helm|terraform|pulumi|vercel|netlify|wrangler|flyctl|heroku|aws|gcloud|az|gh)\b/i,
  /\b(drop|truncate)\s+(table|database|schema)\b/i,
  /\bdelete\s+from\b/i,
  /\b(eval|(ba|z|da|k|fi)?sh|cmd|powershell|pwsh)(\.exe)?\b.*\s[-/](\w*c|command|encodedcommand|enc)\b/i,
]

/** Whether `mode` wants a person's word for what the rules allow. */
export function asks(
  mode: Permission.Mode,
  input: {
    readonly action: string
    readonly resources: readonly string[]
    readonly metadata?: Readonly<Record<string, unknown>>
  },
  rules: PermissionPolicy.Policy,
  saved: PermissionPolicy.Policy,
  options?: PermissionPolicy.EvaluateOptions,
) {
  if (mode === "full" || quiet.has(input.action)) return false
  if (mode === "careful" && ordinary.has(input.action)) return false
  // A command the scanner couldn't take apart carries the reason, and may hide any of these.
  if (mode === "careful" && input.action === "shell" && input.metadata?.reason === undefined)
    if (!input.resources.some((command) => risky.some((pattern) => pattern.test(command)))) return false
  if (input.resources.length === 0) return true
  // "Allow always" and a rule naming exactly this were the person's word already. A blanket allow is not.
  if (PermissionPolicy.evaluateAll(saved, input.action, input.resources, options) === "allow") return false
  return input.resources.some((resource) =>
    PermissionPolicy.isUniversalPattern(PermissionPolicy.evaluate(rules, input.action, resource, options).resource),
  )
}
