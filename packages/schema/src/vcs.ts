export * as Vcs from "./vcs.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "./schema.js"

export const Branch = Schema.Struct({
  current: optional(Schema.String),
  default: optional(Schema.String),
}).annotate({ identifier: "Vcs.Branch" })
export interface Branch extends Schema.Schema.Type<typeof Branch> {}

export const Info = Schema.Struct({
  provider: optional(Schema.String),
  branch: Branch,
}).annotate({ identifier: "Vcs.Info" })
export interface Info extends Schema.Schema.Type<typeof Info> {}

export const BranchList = Schema.Array(Schema.String).annotate({ identifier: "Vcs.BranchList" })
export type BranchList = typeof BranchList.Type

export const Base = Schema.Struct({
  name: Schema.String,
  ref: Schema.String,
  source: Schema.Literals(["reflog", "default"]),
}).annotate({ identifier: "Vcs.Base" })
export interface Base extends Schema.Schema.Type<typeof Base> {}

export const Mode = Schema.Literals(["working", "branch", "committed"]).annotate({ identifier: "Vcs.Mode" })
export type Mode = typeof Mode.Type

/** How a diff lists untracked files: one by one, or each untracked folder as one `dir/` entry. */
export const Untracked = Schema.Literals(["files", "folders"]).annotate({ identifier: "Vcs.Untracked" })
export type Untracked = typeof Untracked.Type

export const FileStatus = Schema.Struct({
  file: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  status: Schema.Literals(["added", "deleted", "modified"]),
}).annotate({ identifier: "Vcs.FileStatus" })
export interface FileStatus extends Schema.Schema.Type<typeof FileStatus> {}

/** What there is to commit, push and propose, beside the changed files `status` lists. */
export const PublishState = Schema.Struct({
  /** Missing while no branch is checked out. */
  branch: optional(Schema.String),
  default: optional(Schema.String),
  /** Missing when the project was never connected to a remote. */
  remote: optional(Schema.String),
  /** Commits the remote doesn't have. */
  ahead: NonNegativeInt,
  /** Whether a pull request page is known for the remote. */
  pull: Schema.Boolean,
}).annotate({ identifier: "Vcs.PublishState" })
export interface PublishState extends Schema.Schema.Type<typeof PublishState> {}

export const PublishInput = Schema.Struct({
  /** The commit message. Not needed when everything is committed already. */
  message: optional(Schema.String),
  push: optional(Schema.Boolean),
  /** Also pushes, from a new branch when the default one is checked out, and returns the page that opens a pull request. */
  pull: optional(Schema.Boolean),
}).annotate({ identifier: "Vcs.PublishInput" })
export interface PublishInput extends Schema.Schema.Type<typeof PublishInput> {}

export const Published = Schema.Struct({
  branch: Schema.String,
  committed: Schema.Boolean,
  pushed: Schema.Boolean,
  /** The page that opens the pull request. */
  pull: optional(Schema.String),
}).annotate({ identifier: "Vcs.Published" })
export interface Published extends Schema.Schema.Type<typeof Published> {}
