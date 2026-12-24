// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import
// Core or Server. Preserve these datatype exports so internal model reorganizations do not require caller migrations.
import type { Effect } from "effect"
import type { HitTab } from "./client.js"

export * from "./generated/index"
export { HitTab } from "./client.js"
export type {
  AgentApi,
  AppApi,
  CommandApi,
  ConfigApi,
  EventApi,
  IntegrationApi,
  ModelApi,
  PluginApi,
  ProviderApi,
  ReferenceApi,
  RpcApi,
  RpcClient,
  WebSearchApi,
  SessionApi,
  SkillApi,
} from "./api.js"
export { Agent } from "@hittab/schema/agent"
export { Command } from "@hittab/schema/command"
export { Config } from "@hittab/schema/config"
export { Credential } from "@hittab/schema/credential"
export { Event } from "@hittab/schema/event"
export { EventLog } from "@hittab/schema/event-log"
export { FileSystem } from "@hittab/schema/filesystem"
export { Form } from "@hittab/schema/form"
export { Integration } from "@hittab/schema/integration"
export { Location } from "@hittab/schema/location"
export { Model } from "@hittab/schema/model"
export { Permission } from "@hittab/schema/permission"
export { PermissionSaved } from "@hittab/schema/permission-saved"
export { Project } from "@hittab/schema/project"
export { Worktree } from "@hittab/schema/worktree"
export { Vcs } from "@hittab/schema/vcs"
export { Provider } from "@hittab/schema/provider"
export { Pty } from "@hittab/schema/pty"
export { Question } from "@hittab/schema/question"
export { Reference } from "@hittab/schema/reference"
export { WebSearch } from "@hittab/schema/websearch"
export { AbsolutePath, RelativePath } from "@hittab/schema/schema"
export { Session } from "@hittab/schema/session"
export { SessionInbox } from "@hittab/schema/session-inbox"
export { SessionMessage } from "@hittab/schema/session-message"
export { Skill } from "@hittab/schema/skill"
export { Prompt } from "@hittab/schema/prompt"
export { PromptInput } from "@hittab/schema/prompt-input"
export type { HitTabEvent } from "@hittab/protocol/groups/event"
export type HitTabClient = Effect.Success<ReturnType<typeof HitTab.make>>
