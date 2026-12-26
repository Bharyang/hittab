export * as Addon from "./addon.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

/** `<owner>--<repo>` in lower case: the folder an add-on is kept in, and its name in routes. */
export const ID = Schema.String.check(Schema.isPattern(/^[a-z0-9-]+--[a-z0-9._-]+$/)).pipe(
  Schema.brand("Addon.ID"),
  Schema.annotate({ identifier: "Addon.ID" }),
)
export type ID = typeof ID.Type

export const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)).annotate({ identifier: "Addon.Commit" })
export type Commit = typeof Commit.Type

export interface Skill extends Schema.Schema.Type<typeof Skill> {}
export const Skill = Schema.Struct({
  name: Schema.String,
  description: Schema.String.pipe(optional),
}).annotate({ identifier: "Addon.Skill" })

export interface Server extends Schema.Schema.Type<typeof Server> {}
export const Server = Schema.Struct({
  name: Schema.String,
  /** The command this computer runs, or the address it connects to. */
  target: Schema.String,
  type: Schema.Literals(["local", "remote"]),
}).annotate({ identifier: "Addon.Server" })

/** A GitHub repository in the Claude Code or Codex plugin layout: its skills and its MCP servers. */
export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  name: Schema.String,
  description: Schema.String.pipe(optional),
  /** The repository's page. */
  url: Schema.String,
  /** The commit it was read at. Installing takes this commit, so what was shown is what arrives. */
  commit: Commit,
  license: Schema.String.pipe(optional),
  skills: Schema.Array(Skill),
  servers: Schema.Array(Server),
  /** Parts of the plugin HitTab leaves out, such as `hooks`. */
  unused: Schema.Array(Schema.String),
}).annotate({ identifier: "Addon.Info" })
