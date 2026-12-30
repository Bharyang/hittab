export * as TodoTool from "./todo.js"

import { ToolFailure } from "@hittab/ai/effect"
import type { Context } from "@hittab/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import DESCRIPTION from "../todowrite.txt"

export const name = "todowrite"

export const Info = Schema.Struct({
  content: Schema.String.annotate({
    description: "The step in a few everyday words the user will recognize, such as 'Let customers pay by card'",
  }),
  status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"]).annotate({
    description: "Current status of the task: pending, in_progress, completed, cancelled",
  }),
})
export type Info = typeof Info.Type

export const Input = Schema.Struct({
  intro: Schema.optionalKey(Schema.String).annotate({
    description:
      "One short sentence telling the user what you are about to do for this request, shown over the steps. Send it with a new list.",
  }),
  todos: Schema.Array(Info).annotate({ description: "All the steps, in the order you do them" }),
})

export const Output = Schema.Struct({
  todos: Schema.Array(Info),
})
export type Output = typeof Output.Type

export const summarize = (todos: ReadonlyArray<Info>) => {
  if (todos.length === 0) return "Todos cleared"
  const count = (status: Info["status"]) => todos.filter((todo) => todo.status === status).length
  const counts = [
    `${count("completed")}/${todos.length} completed`,
    ...(["in_progress", "pending", "cancelled"] as const).flatMap((status) =>
      count(status) ? [`${count(status)} ${status.replace("_", " ")}`] : [],
    ),
  ].join(", ")
  const active = todos.filter((todo) => todo.status === "in_progress").map((todo) => JSON.stringify(todo.content))
  if (active.length === 0) return `Todos updated: ${counts}`
  // Said here too, since AIs tend to be on the next step long before they tick off the last one.
  return `Todos updated: ${counts}. In progress: ${active.join(", ")}. The user watches this list: the moment that is done, tick it off in the same message as your next tool call.`
}

export const Plugin = {
  id: "hittab.tool.todo",
  effect: Effect.fn("TodoTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name,
          options: { codemode: false },
          description: DESCRIPTION,
          input: Input,
          output: Output,
          execute: (input, context) =>
            permission
              .assert({
                action: name,
                resources: ["*"],
                save: ["*"],
                ...Permission.invocation(context),
              })
              .pipe(
                Effect.mapError((error) => new ToolFailure({ message: "Unable to update todos", error })),
                Effect.as({
                  output: { todos: input.todos },
                  content: summarize(input.todos),
                  metadata: { todos: input.todos },
                }),
              ),
        })
      })
      .pipe(Effect.orDie)
  }),
}
