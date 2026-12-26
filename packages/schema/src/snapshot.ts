export * as Snapshot from "./snapshot.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

export const ID = Schema.String.pipe(Schema.brand("Snapshot.ID"), Schema.annotate({ identifier: "Snapshot.ID" }))
export type ID = typeof ID.Type

/** What undo can bring back in a folder. */
export interface Status extends Schema.Schema.Type<typeof Status> {}
export const Status = Schema.Struct({
  active: Schema.Boolean,
  /** Why there is no undo: turned off, too many files, a home folder or whole drive, or a place it can't work. */
  reason: Schema.Literals(["disabled", "large", "broad", "unsupported", "failed"]).pipe(optional),
  /** Files too large to be copied, relative to the project; the first 50. */
  left: Schema.Array(Schema.String),
}).annotate({ identifier: "Snapshot.Status" })
