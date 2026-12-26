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

/** How a pull request's automatic checks stand, all together. */
export const PullChecks = Schema.Literals(["none", "running", "passed", "failed"]).annotate({
  identifier: "Vcs.PullChecks",
})
export type PullChecks = typeof PullChecks.Type

export const Pull = Schema.Struct({
  number: NonNegativeInt,
  title: Schema.String,
  author: Schema.String,
  /** The branch with the changes, and the one they go into. */
  branch: Schema.String,
  base: Schema.String,
  url: Schema.String,
  state: Schema.Literals(["open", "draft", "merged", "closed"]),
  checks: PullChecks,
  review: Schema.Literals(["none", "waiting", "approved", "changes"]),
  /** Milliseconds since 1970. */
  updated: Schema.Finite,
}).annotate({ identifier: "Vcs.Pull" })
export interface Pull extends Schema.Schema.Type<typeof Pull> {}

export const PullList = Schema.Struct({
  /** `unsupported` when the project isn't on GitHub, `signin` when this computer isn't signed in there. */
  access: Schema.Literals(["ready", "signin", "unsupported"]),
  repository: optional(Schema.String),
  items: Schema.Array(Pull),
}).annotate({ identifier: "Vcs.PullList" })
export interface PullList extends Schema.Schema.Type<typeof PullList> {}

export const PullCheck = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["running", "passed", "failed", "skipped"]),
  url: optional(Schema.String),
  /** Set when its log can be read. */
  job: optional(NonNegativeInt),
}).annotate({ identifier: "Vcs.PullCheck" })
export interface PullCheck extends Schema.Schema.Type<typeof PullCheck> {}

export const PullComment = Schema.Struct({
  author: Schema.String,
  body: Schema.String,
  created: Schema.Finite,
  /** What a review decided. */
  verdict: optional(Schema.Literals(["approved", "changes"])),
  /** The code it is about. */
  file: optional(Schema.String),
  line: optional(NonNegativeInt),
}).annotate({ identifier: "Vcs.PullComment" })
export interface PullComment extends Schema.Schema.Type<typeof PullComment> {}

export const PullFile = Schema.Struct({
  file: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  /** Missing for binary and very large files. */
  patch: optional(Schema.String),
}).annotate({ identifier: "Vcs.PullFile" })
export interface PullFile extends Schema.Schema.Type<typeof PullFile> {}

export const PullMergeWay = Schema.Literals(["merge", "squash", "rebase"]).annotate({ identifier: "Vcs.PullMergeWay" })
export type PullMergeWay = typeof PullMergeWay.Type

export const PullDetail = Schema.Struct({
  pull: Pull,
  body: Schema.String,
  /** The commit everything here describes. */
  head: Schema.String,
  /** Whether it is the signed-in person's own, which they can't approve. */
  mine: Schema.Boolean,
  checks: Schema.Array(PullCheck),
  comments: Schema.Array(PullComment),
  files: Schema.Array(PullFile),
  /** All changed files, of which `files` has the first hundred. */
  changed: NonNegativeInt,
  /** The ways the repository allows, the usual one first. */
  ways: Schema.Array(PullMergeWay),
  /** Why it can't be merged now. */
  blocked: optional(Schema.Literals(["closed", "draft", "conflicts", "behind", "rules", "access"])),
}).annotate({ identifier: "Vcs.PullDetail" })
export interface PullDetail extends Schema.Schema.Type<typeof PullDetail> {}

export const PullReply = Schema.Struct({
  kind: Schema.Literals(["comment", "approve", "changes"]),
  /** Not needed to approve. */
  body: optional(Schema.String),
}).annotate({ identifier: "Vcs.PullReply" })
export interface PullReply extends Schema.Schema.Type<typeof PullReply> {}

export const PullMerge = Schema.Struct({
  way: PullMergeWay,
  /** The commit that was looked at. Anything pushed since stops the merge. */
  head: Schema.String,
}).annotate({ identifier: "Vcs.PullMerge" })
export interface PullMerge extends Schema.Schema.Type<typeof PullMerge> {}

export const PullLog = Schema.Struct({ text: Schema.String }).annotate({ identifier: "Vcs.PullLog" })
export interface PullLog extends Schema.Schema.Type<typeof PullLog> {}
