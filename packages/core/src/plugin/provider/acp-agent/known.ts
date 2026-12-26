export * as KnownAgents from "./known.js"

/** Another company's coding agent that speaks the Agent Client Protocol, started as its own program. */
export interface Agent {
  readonly id: string
  readonly name: string
  /** The program a person installs, and how it starts as an agent. */
  readonly program: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  /** Starts it through npm's runner, which downloads this exact version the first time. `program` only shows it is there. */
  readonly bridge?: string
  /** Sign-ins it has to be told to use, best first. Only ones it already has: these never open a browser. */
  readonly saved?: readonly string[]
  /** What to type in a terminal when it isn't signed in. */
  readonly login: string
}

// The commands are those of the protocol's own registry, https://agentclientprotocol.com/registry.
export const all: readonly Agent[] = [
  {
    id: "codex",
    name: "Codex",
    program: "codex",
    args: [],
    bridge: "@agentclientprotocol/codex-acp@2.18.0",
    login: "codex login",
  },
  { id: "copilot", name: "GitHub Copilot", program: "copilot", args: ["--acp"], login: "copilot login" },
  {
    id: "grok",
    name: "Grok Build",
    program: "grok",
    args: ["agent", "stdio"],
    saved: ["cached_token", "xai.api_key"],
    login: "grok login",
  },
  { id: "gemini", name: "Gemini CLI", program: "gemini", args: ["--acp"], login: "gemini" },
  { id: "cursor", name: "Cursor", program: "cursor-agent", args: ["acp"], login: "cursor-agent login" },
  { id: "qwen", name: "Qwen Code", program: "qwen", args: ["--acp"], login: "qwen" },
  { id: "kimi", name: "Kimi Code", program: "kimi", args: ["acp"], login: "kimi login" },
  { id: "goose", name: "goose", program: "goose", args: ["acp"], login: "goose configure" },
  { id: "cline", name: "Cline", program: "cline", args: ["--acp"], login: "cline auth" },
  {
    id: "auggie",
    name: "Auggie",
    program: "auggie",
    args: ["--acp"],
    env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
    login: "auggie auth login",
  },
  { id: "devin", name: "Devin", program: "devin", args: ["acp"], login: "devin login" },
  { id: "vibe", name: "Mistral Vibe", program: "vibe-acp", args: [], login: "vibe --setup" },
]
