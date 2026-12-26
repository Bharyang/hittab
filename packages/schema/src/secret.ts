export * as Secret from "./secret.js"

import { Schema } from "effect"

/** Also the name of the environment variable commands read it from. */
export const Name = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)).annotate({
  identifier: "Secret.Name",
})

export interface List extends Schema.Schema.Type<typeof List> {}
export const List = Schema.Struct({
  names: Schema.Array(Schema.String),
  kept: Schema.Literals(["vault", "memory"]).annotate({
    description:
      "vault: the computer's own password store keeps them. memory: this computer has none, so they are gone when the server stops.",
  }),
}).annotate({ identifier: "Secret.List" })
