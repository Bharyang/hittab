import { NodeFileSystem } from "@effect/platform-node"
import { compile, emitEffectImported, emitEffectShape, emitPromise, write } from "@hittab/httpapi-codegen"
import {
  ClientApi,
  clientNamespace,
  deprecatedClientPaths,
  effectOmitEndpoints,
  groupNames,
  promiseOmitEndpoints,
} from "@hittab/protocol/client"
import { Agent } from "@hittab/schema/agent"
import { Artifact } from "@hittab/schema/artifact"
import { Automation } from "@hittab/schema/automation"
import { BlobStore } from "@hittab/schema/blob-store"
import { Command } from "@hittab/schema/command"
import { Config } from "@hittab/schema/config"
import { ConfigProvider } from "@hittab/schema/config/provider"
import { Credential } from "@hittab/schema/credential"
import { Event } from "@hittab/schema/event"
import { EventLog } from "@hittab/schema/event-log"
import { FileDiff } from "@hittab/schema/file-diff"
import { FileSystem } from "@hittab/schema/filesystem"
import { Form } from "@hittab/schema/form"
import { Generate } from "@hittab/schema/generate"
import { Instruction } from "@hittab/schema/instruction"
import { InstructionEntry } from "@hittab/schema/instruction-entry"
import { Integration } from "@hittab/schema/integration"
import { Job } from "@hittab/schema/job"
import { Location } from "@hittab/schema/location"
import { Mcp } from "@hittab/schema/mcp"
import { Model } from "@hittab/schema/model"
import { Money } from "@hittab/schema/money"
import { Permission } from "@hittab/schema/permission"
import { PermissionSaved } from "@hittab/schema/permission-saved"
import { Addon } from "@hittab/schema/addon"
import { Plugin } from "@hittab/schema/plugin"
import { Project } from "@hittab/schema/project"
import { Worktree } from "@hittab/schema/worktree"
import { AgentAttachment, FileAttachment, Prompt, PromptMention } from "@hittab/schema/prompt"
import { PromptInput } from "@hittab/schema/prompt-input"
import { Provider } from "@hittab/schema/provider"
import { Pty } from "@hittab/schema/pty"
import { Push } from "@hittab/schema/push"
import { Telegram } from "@hittab/schema/telegram"
import { PtyTicket } from "@hittab/schema/pty-ticket"
import { Question } from "@hittab/schema/question"
import { Reference } from "@hittab/schema/reference"
import { AbsolutePath, RelativePath } from "@hittab/schema/schema"
import { Session } from "@hittab/schema/session"
import { SessionAsset } from "@hittab/schema/session-asset"
import { SessionContextUsage } from "@hittab/schema/session-context-usage"
import { SessionMessage } from "@hittab/schema/session-message"
import { SessionInbox } from "@hittab/schema/session-inbox"
import { Shell } from "@hittab/schema/shell"
import { Skill } from "@hittab/schema/skill"
import { Snapshot } from "@hittab/schema/snapshot"
import { UsageLimits } from "@hittab/schema/usage-limits"
import { Vcs } from "@hittab/schema/vcs"
import { WebSearch } from "@hittab/schema/websearch"
import { Workspace } from "@hittab/schema/workspace"
import { Effect, Schema } from "effect"
import { fileURLToPath } from "url"

const promiseContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: promiseOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: effectOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectTypeReferences = [
  ...namespaceTypes("Agent", "@hittab/schema/agent", Agent),
  ...namespaceTypes("Artifact", "@hittab/schema/artifact", Artifact),
  ...namespaceTypes("BlobStore", "@hittab/schema/blob-store", BlobStore),
  ...namespaceTypes("Automation", "@hittab/schema/automation", Automation),
  ...namespaceTypes("Command", "@hittab/schema/command", Command),
  ...namespaceTypes("Config", "@hittab/schema/config", Config),
  typeReference("ConfigProvider.Info", "@hittab/schema/config/provider", ConfigProvider.Info),
  ...namespaceTypes("Credential", "@hittab/schema/credential", Credential),
  ...namespaceTypes("Event", "@hittab/schema/event", Event),
  ...namespaceTypes("EventLog", "@hittab/schema/event-log", EventLog),
  ...namespaceTypes("FileDiff", "@hittab/schema/file-diff", FileDiff),
  ...namespaceTypes("FileSystem", "@hittab/schema/filesystem", FileSystem),
  ...namespaceTypes("Form", "@hittab/schema/form", Form),
  ...namespaceTypes("Generate", "@hittab/schema/generate", Generate),
  ...namespaceTypes("Instruction", "@hittab/schema/instruction", Instruction),
  ...namespaceTypes("InstructionEntry", "@hittab/schema/instruction-entry", InstructionEntry),
  ...namespaceTypes("Integration", "@hittab/schema/integration", Integration),
  ...namespaceTypes("Job", "@hittab/schema/job", Job),
  typeReference("Location.PublicRef", "@hittab/schema/location", Location.PublicRef),
  typeReference("Location.PublicInfo", "@hittab/schema/location", Location.PublicInfo),
  ...namespaceTypes("Mcp", "@hittab/schema/mcp", Mcp),
  ...namespaceTypes("Model", "@hittab/schema/model", Model),
  ...namespaceTypes("Money", "@hittab/schema/money", Money),
  ...namespaceTypes("Permission", "@hittab/schema/permission", Permission),
  ...namespaceTypes("PermissionSaved", "@hittab/schema/permission-saved", PermissionSaved),
  ...namespaceTypes("Plugin", "@hittab/schema/plugin", Plugin),
  ...namespaceTypes("Addon", "@hittab/schema/addon", Addon),
  ...namespaceTypes("Project", "@hittab/schema/project", Project),
  ...namespaceTypes("Worktree", "@hittab/schema/worktree", Worktree),
  ...namespaceTypes("PromptInput", "@hittab/schema/prompt-input", PromptInput),
  ...namespaceTypes("Provider", "@hittab/schema/provider", Provider),
  ...namespaceTypes("Pty", "@hittab/schema/pty", Pty),
  ...namespaceTypes("Push", "@hittab/schema/push", Push),
  ...namespaceTypes("Telegram", "@hittab/schema/telegram", Telegram),
  ...namespaceTypes("PtyTicket", "@hittab/schema/pty-ticket", PtyTicket),
  ...namespaceTypes("Question", "@hittab/schema/question", Question),
  ...namespaceTypes("Reference", "@hittab/schema/reference", Reference),
  ...namespaceTypes("Session", "@hittab/schema/session", Session),
  ...namespaceTypes("SessionAsset", "@hittab/schema/session-asset", SessionAsset),
  ...namespaceTypes("SessionContextUsage", "@hittab/schema/session-context-usage", SessionContextUsage),
  ...namespaceTypes("SessionMessage", "@hittab/schema/session-message", SessionMessage),
  ...namespaceTypes("SessionInbox", "@hittab/schema/session-inbox", SessionInbox),
  ...namespaceTypes("Shell", "@hittab/schema/shell", Shell),
  ...namespaceTypes("Skill", "@hittab/schema/skill", Skill),
  ...namespaceTypes("Snapshot", "@hittab/schema/snapshot", Snapshot),
  ...namespaceTypes("UsageLimits", "@hittab/schema/usage-limits", UsageLimits),
  ...namespaceTypes("Vcs", "@hittab/schema/vcs", Vcs),
  ...namespaceTypes("WebSearch", "@hittab/schema/websearch", WebSearch),
  ...namespaceTypes("Workspace", "@hittab/schema/workspace", Workspace),
  typeReference("Prompt", "@hittab/schema/prompt", Prompt),
  typeReference("PromptMention", "@hittab/schema/prompt", PromptMention),
  typeReference("FileAttachment", "@hittab/schema/prompt", FileAttachment),
  typeReference("AgentAttachment", "@hittab/schema/prompt", AgentAttachment),
  typeReference("AbsolutePath", "@hittab/schema/schema", AbsolutePath),
  typeReference("RelativePath", "@hittab/schema/schema", RelativePath),
]

await Effect.runPromise(
  Effect.all(
    [
      write(
        emitPromise(promiseContract, {
          mutableOutputs: true,
        }),
        fileURLToPath(new URL("../src/promise/generated", import.meta.url)),
      ),
      write(
        emitEffectImported(effectContract, {
          module: "../../contract",
          api: "ClientApi",
          shapeModule: "../api/api.js",
        }),
        fileURLToPath(new URL("../src/effect/generated", import.meta.url)),
      ),
      write(
        emitEffectShape(effectContract, {
          typeReferences: effectTypeReferences,
          outputTypes: {
            "event.subscribe": {
              name: "HitTabEvent",
              import: 'import type { HitTabEvent } from "@hittab/protocol/groups/event"',
            },
          },
        }),
        fileURLToPath(new URL("../src/effect/api", import.meta.url)),
      ),
    ],
    { concurrency: 3, discard: true },
  ).pipe(Effect.provide(NodeFileSystem.layer)),
)

function namespaceTypes(namespace: string, module: string, values: object) {
  return Object.entries(values).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [typeReference(`${namespace}.${name}`, module, schema)] : [],
  )
}

function typeReference(name: string, module: string, schema: Schema.Top) {
  return {
    schema,
    name,
    import: `import type { ${name.split(".")[0]} } from ${JSON.stringify(module)}`,
  }
}
