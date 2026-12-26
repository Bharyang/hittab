import { Agent } from "@hittab/core/agent"
import { App } from "@hittab/core/app"
import { Artifact } from "@hittab/core/artifact"
import { BlobStore } from "@hittab/core/blob-store"
import { AISDK } from "@hittab/core/aisdk"
import { Automation } from "@hittab/core/automation"
import { Command } from "@hittab/core/command"
import { Config } from "@hittab/core/config"
import { Credential } from "@hittab/core/credential"
import { Database } from "@hittab/core/database/database"
import { aiHttpClient } from "@hittab/core/effect/app-node-platform"
import { Environment } from "@hittab/core/environment/index"
import { FileAccess } from "@hittab/core/file-access"
import { Flag } from "@hittab/core/flag"
import { LayerNodePlatform } from "@hittab/util/effect/app-node-platform"
import { AppProcess } from "@hittab/util/process"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Bus } from "@hittab/core/bus"
import { FileSystem } from "@hittab/core/filesystem"
import { FSUtil } from "@hittab/util/fs-util"
import { Global } from "@hittab/util/global"
import { Form } from "@hittab/core/form"
import { Generate } from "@hittab/core/generate"
import { InstructionDiscovery } from "@hittab/core/instruction-discovery"
import { Identity } from "@hittab/core/identity"
import { Integration } from "@hittab/core/integration"
import { Job } from "@hittab/core/job"
import { KV } from "@hittab/core/kv"
import { Location } from "@hittab/core/location"
import { Machines } from "@hittab/core/machine/machines"
import { Mcp } from "@hittab/core/mcp/index"
import { Model } from "@hittab/core/model"
import { ModelsDev } from "@hittab/core/models-dev"
import { Npm } from "@hittab/util/npm"
import { Plugin } from "@hittab/core/plugin"
import { PluginHooks } from "@hittab/core/plugin/hooks"
import { ClaudeWebSearch } from "@hittab/core/plugin/provider/claude-agent/claude/websearch"
import { ProviderRefresh } from "@hittab/core/plugin/provider/refresh"
import { Provider } from "@hittab/core/provider"
import { PushList } from "@hittab/core/push/list"
import { PushSender } from "@hittab/core/push/sender"
import { Session } from "@hittab/core/session"
import { SessionInbox } from "@hittab/core/session/inbox"
import { SessionRunnerModel } from "@hittab/core/session/runner/model"
import { Secret } from "@hittab/core/secret"
import { SharedCache } from "@hittab/core/shared-cache"
import { InstructionEntry } from "@hittab/core/session/instruction-entry"
import { PersistentPty } from "@hittab/core/persistent-pty"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { AppNodeBuilder } from "@hittab/core/effect/app-node-builder"
import { Permission } from "@hittab/core/permission"
import { Reference } from "@hittab/core/reference"
import { Rpc } from "@hittab/core/rpc"
import { Skill } from "@hittab/core/skill"
import { SkillDiscovery } from "@hittab/core/skill/discovery"
import { Watcher } from "@hittab/core/filesystem/watcher"
import { Tool } from "@hittab/core/tool"
import { Vcs } from "@hittab/core/vcs"
import { VideoGeneration } from "@hittab/core/video-generation"
import { WebSearch } from "@hittab/core/websearch"
import { Worktree } from "@hittab/core/worktree"
import { WorktreeStrategies } from "@hittab/core/worktree/strategies"
import { Effect, Layer } from "effect"
import { tempLocationLayer } from "../fixture/location"
import { emptyMcpLayer } from "../fixture/mcp"
import { offlineModels } from "../fixture/models"

const npmLayer = Layer.succeed(
  Npm.Service,
  Npm.Service.of({
    add: (name) => Effect.succeed({ directory: "", name }),
    resolve: (name) => Effect.succeed({ directory: "", name }),
    check: () => Effect.succeed(false),
    update: (name) => Effect.succeed({ directory: "", name }),
    follows: () => Effect.succeed(false),
    reject: () => Effect.succeed(false),
    which: () => Effect.undefined,
  }),
)

const generateLayer = Layer.succeed(
  Generate.Service,
  Generate.Service.of({
    text: () => Effect.succeed(""),
    speech: () => Effect.die("unused"),
    image: () => Effect.die("unused"),
    decisions: () => Effect.die("unused"),
    transcription: () => Effect.die("unused"),
    video: {
      start: () => Effect.die("unused"),
      status: () => Effect.die("unused"),
      result: () => Effect.die("unused"),
      cancel: () => Effect.die("unused"),
    },
  }),
)

const configLayer = Config.testLayer()

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: () => Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    mode: () => Effect.succeed(undefined),
    setMode: () => Effect.void,
    nested: () => Effect.void,
  }),
)

export const makePluginTestLayer = (
  permission = permissionLayer,
  generate = generateLayer,
  replacements: LayerNode.Replacements = [],
) =>
  AppNodeBuilder.build(
    LayerNode.group([
      App.node,
      AppProcess.node,
      FileSystem.node,
      FSUtil.node,
      Location.node,
      Npm.node,
      Credential.node,
      Config.node,
      Flag.node,
      Database.node,
      Environment.node,
      FileAccess.node,
      Global.node,
      Bus.node,
      Form.node,
      Generate.node,
      LayerNodePlatform.httpClient,
      aiHttpClient,
      Plugin.node,
      ProviderRefresh.node,
      Agent.node,
      Artifact.node,
      AISDK.node,
      Automation.node,
      BlobStore.node,
      ClaudeWebSearch.node,
      Provider.node,
      Model.node,
      ModelsDev.node,
      Command.node,
      InstructionDiscovery.node,
      Identity.node,
      Integration.node,
      Job.node,
      KV.node,
      Machines.node,
      Mcp.node,
      SessionInbox.node,
      Session.node,
      SessionRunnerModel.node,
      Secret.node,
      SharedCache.node,
      InstructionEntry.node,
      PersistentPty.node,
      LocationServiceMap.node,
      Permission.node,
      PluginHooks.node,
      PushList.node,
      PushSender.node,
      Reference.node,
      Rpc.node,
      Skill.node,
      SkillDiscovery.node,
      Tool.node,
      Vcs.node,
      VideoGeneration.node,
      Watcher.node,
      WebSearch.node,
      Worktree.node,
      WorktreeStrategies.node,
    ]),
    [
      Location.node.replace(tempLocationLayer),
      Npm.node.replace(npmLayer),
      Config.node.replace(configLayer),
      Mcp.node.replace(emptyMcpLayer),
      Generate.node.replace(generate),
      Permission.node.replace(permission),
      offlineModels,
      ...replacements,
    ],
  ).pipe(Layer.provideMerge(configLayer))

export const PluginTestLayer = makePluginTestLayer()
