export * as TurnOnTool from "./turn-on.js"

import type { Context } from "@hittab/plugin/effect/plugin"
import { ToolFailure } from "@hittab/ai/effect"
import type { Patch } from "@hittab/schema/config"
import { Clock, Effect, Schedule, Schema } from "effect"
import { Config } from "../../config.js"
import { Environment } from "../../environment/index.js"
import { Form } from "../../form.js"
import { Integration } from "../../integration.js"
import { Mcp } from "../../mcp/index.js"
import { Permission } from "../../permission.js"

export const name = "turn_on"

type Switch = {
  readonly title: string
  readonly about: string
  readonly patch: Patch
  readonly on: (entries: Parameters<typeof Config.latest>[0]) => boolean
}

const switches: Record<string, Switch> = {
  automations: {
    title: "Automations",
    about: "run a task on a schedule",
    patch: { automations: true },
    on: (entries) => Config.latest(entries, "automations") !== false,
  },
  project_memory: {
    title: "Project memory",
    about: "remember what is done and what is left across chats",
    patch: { project_memory: true },
    on: (entries) => Config.latest(entries, "project_memory") !== false,
  },
}

/**
 * Add-ons the agent may offer. Only services listed here can be offered, so a web page or file the agent reads can't
 * talk it into installing something else. Each runs on its maker's own server: nothing is downloaded, and the ones that
 * need an account accept a browser sign-in without registering an app first.
 */
export const addons = {
  context7: { title: "Context7", about: "current docs of code libraries", url: "https://mcp.context7.com/mcp" },
  deepwiki: {
    title: "DeepWiki",
    about: "answers about public GitHub repositories",
    url: "https://mcp.deepwiki.com/mcp",
  },
  microsoft_learn: {
    title: "Microsoft Learn",
    about: "Microsoft and Azure docs",
    url: "https://learn.microsoft.com/api/mcp",
  },
  cloudflare_docs: { title: "Cloudflare Docs", about: "Cloudflare docs", url: "https://docs.mcp.cloudflare.com/mcp" },
  hugging_face: { title: "Hugging Face", about: "models, datasets and papers", url: "https://huggingface.co/mcp" },
  linear: { title: "Linear", about: "issues and projects", url: "https://mcp.linear.app/mcp", signIn: true },
  notion: { title: "Notion", about: "pages and databases", url: "https://mcp.notion.com/mcp", signIn: true },
  atlassian: {
    title: "Atlassian",
    about: "Jira and Confluence",
    url: "https://mcp.atlassian.com/v1/mcp",
    signIn: true,
  },
  sentry: { title: "Sentry", about: "errors and crashes", url: "https://mcp.sentry.dev/mcp", signIn: true },
  stripe: { title: "Stripe", about: "payments and customers", url: "https://mcp.stripe.com", signIn: true },
  vercel: { title: "Vercel", about: "deployments and logs", url: "https://mcp.vercel.com", signIn: true },
  supabase: { title: "Supabase", about: "databases and projects", url: "https://mcp.supabase.com/mcp", signIn: true },
  canva: { title: "Canva", about: "designs", url: "https://mcp.canva.com/mcp", signIn: true },
} satisfies Record<
  string,
  { readonly title: string; readonly about: string; readonly url: string; readonly signIn?: true }
>

const list = (entries: Record<string, { readonly about: string }>) =>
  Object.entries(entries)
    .map(([id, entry]) => `${id} (${entry.about})`)
    .join(", ")

export const description = `Install an add-on or turn on a HitTab feature, right from the chat. When the user mentions one of these services and you have no tool for it, call this first: web search and fetch can't see what is in the user's account.

- Add-ons: ${list(addons)}.
- Features: ${list(switches)}.
- Also takes the name of an MCP server the user configured but turned off.

The user sees one question and answers with a click, then you continue in the same turn. Never send them to Settings or ask in text first. Call it only when the current task needs it. If the user says no, continue without it and don't offer it again unless they ask.`

export const Input = Schema.Struct({
  name: Schema.String.annotate({ description: "One of the features, add-ons or MCP server names above." }),
  reason: Schema.String.annotate({
    description: "One short sentence said to the user, in their language, on what you need it for, such as \"I need it to read your Roadmap page.\"",
  }),
})

export const Output = Schema.Struct({
  status: Schema.Literals(["on", "already_on", "declined", "needs_sign_in", "failed"]),
})

export const Plugin = {
  id: "hittab.tool.turn-on",
  effect: Effect.fn("TurnOnTool.Plugin")(function* (ctx: Context) {
    const config = yield* Config.Service
    const environment = yield* Environment.Service
    const forms = yield* Form.Service
    const integrations = yield* Integration.Service
    const mcp = yield* Mcp.Service
    const permission = yield* Permission.Service

    const server = (id: string) => Effect.map(mcp.servers(), (servers) => servers.find((item) => item.name === id))

    /** Waits up to 30 seconds for the add-on to leave the `waiting` states; one that doesn't counts as it stands. */
    const settled = (id: string, ...waiting: readonly Mcp.Status["status"][]) =>
      Effect.gen(function* () {
        const until = (yield* Clock.currentTimeMillis) + 30_000
        return yield* server(id).pipe(
          Effect.flatMap((found) =>
            Effect.map(Clock.currentTimeMillis, (now) => ({
              found,
              done: now >= until || (found !== undefined && !waiting.includes(found.status.status)),
            })),
          ),
          Effect.repeat({ until: (state) => state.done, schedule: Schedule.spaced("200 millis") }),
          Effect.map((state) => state.found),
        )
      })

    /** Opens the add-on's own sign-in page in the browser and waits until the user finishes there. */
    const signIn = (id: string, title: string) =>
      Effect.gen(function* () {
        const integrationID = (yield* server(id))?.integrationID
        const integration = integrationID ? yield* integrations.get(integrationID) : undefined
        const method = integration?.methods.find((item) => item.type === "oauth")
        if (!integration || !method || method.type !== "oauth" || !environment.local) return false
        const attempt = yield* integrations.oauth.connect({
          integrationID: integration.id,
          methodID: method.id,
          label: title,
        })
        const cancel = integrations.oauth.cancel({ integrationID: integration.id, attemptID: attempt.attemptID })
        return yield* Effect.gen(function* () {
          const { openUrl } = yield* Effect.promise(() => import("@hittab/util/open"))
          yield* Effect.tryPromise(() => openUrl(attempt.url))
          const status = yield* integrations.oauth
            .status({ integrationID: integration.id, attemptID: attempt.attemptID })
            .pipe(
              Effect.repeat({ until: (state) => state.status !== "pending", schedule: Schedule.spaced("1 second") }),
            )
          return status.status === "complete"
        }).pipe(
          Effect.timeoutOrElse({ duration: "5 minutes", orElse: () => Effect.succeed(false) }),
          Effect.ensuring(cancel),
        )
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("add-on sign-in failed", { addon: id, error }).pipe(Effect.as(false)),
        ),
      )

    const finish = (id: string, title: string) =>
      Effect.gen(function* () {
        const first = yield* settled(id, "pending", "disabled")
        const found =
          first?.status.status === "needs_auth" && (yield* signIn(id, title))
            ? yield* settled(id, "pending", "needs_auth")
            : first
        if (found?.status.status === "connected")
          return result("on", `${title} is on. Its tools are available from your next step; continue the task.`)
        if (found?.status.status === "needs_auth")
          return result(
            "needs_sign_in",
            `${title} is installed, but the sign-in in the browser wasn't finished. Call turn_on again when the user is ready to sign in.`,
          )
        return result(
          "failed",
          `${title} is installed but doesn't answer yet${found?.status.status === "failed" ? `: ${found.status.error}` : ""}. Continue without it.`,
        )
      })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const id = input.name.trim()
              const feature = Object.hasOwn(switches, id) ? switches[id] : undefined
              const existing = feature ? undefined : yield* server(id)
              const addon = Object.entries(addons).find(([key]) => key === id)?.[1]
              const title = feature?.title ?? addon?.title ?? id
              if (feature?.on(yield* config.entries()) || existing?.status.status === "connected")
                return result("already_on", `${title} is already on.`)
              if (!feature && !existing && !addon)
                return yield* new ToolFailure({
                  message: `HitTab can't turn on "${id}". Choose a name from the tool's description, or continue without it.`,
                })
              yield* permission
                .assert({ action: name, resources: [id], ...Permission.invocation(context) })
                .pipe(Effect.mapError((error) => new ToolFailure({ message: `Permission denied: ${name}`, error })))

              const install = !feature && !existing
              const yes = install ? "Install" : existing?.status.status === "needs_auth" ? "Sign in" : "Turn on"
              const signsIn = install ? addon && "signIn" in addon : existing?.status.status === "needs_auth"
              const state = yield* forms
                .ask({
                  sessionID: context.sessionID,
                  title: `${yes} ${title}?`,
                  metadata: { kind: "question", tool: { messageID: context.messageID, id: context.id } },
                  fields: [
                    {
                      key: "q0",
                      type: "string",
                      title,
                      description: `${yes} ${title}? ${input.reason}`,
                      custom: false,
                      options: [
                        {
                          value: yes,
                          label: yes,
                          description: signsIn
                            ? "Opens a sign-in page in your browser, then the work continues here."
                            : install && addon
                              ? `Connects to ${new URL(addon.url).host}. The work continues right away.`
                              : "The work continues right away.",
                        },
                        { value: "no", label: "Not now", description: "Continue without it." },
                      ],
                    },
                  ],
                })
                .pipe(Effect.orDie)
              if (state.status !== "answered" || state.answer.q0 !== yes)
                return result(
                  "declined",
                  `The user chose not to use ${title}. Continue without it and don't offer it again unless they ask.`,
                )

              const update = config.update
              if (!update) return yield* new ToolFailure({ message: "This server's settings can't be changed" })
              const save = (patch: Patch) =>
                update(patch).pipe(
                  Effect.mapError((error) => new ToolFailure({ message: `Unable to turn on ${title}`, error })),
                )
              if (feature) {
                yield* save(feature.patch)
                return result("on", `${title} is on. Continue the task.`)
              }
              if (install && addon) yield* save({ mcp: { servers: { [id]: { type: "remote", url: addon.url } } } })
              // Only for this run of HitTab: saving would copy a configuration whose secrets are already filled in.
              if (existing?.status.status === "disabled" || existing?.status.status === "failed")
                yield* mcp
                  .connect(id)
                  .pipe(Effect.mapError((error) => new ToolFailure({ message: `Unable to turn on ${title}`, error })))
              return yield* finish(id, title)
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}

const result = (status: (typeof Output.Type)["status"], content: string) => ({ output: { status }, content })
