export * as SessionRunnerRetry from "./retry.js"

import { AIError } from "@hittab/ai/effect"
import { Agent } from "@hittab/schema/agent"
import { Model } from "@hittab/schema/model"
import { SessionError } from "@hittab/schema/session-error"
import { Clock, Duration, Effect } from "effect"
import { Bus } from "../../bus.js"
import { ModelRetry } from "../../model-retry.js"
import type { PluginHooks } from "../../plugin/hooks.js"
import { SessionEvent } from "../event.js"
import { SessionMessage } from "../message.js"
import { SessionSchema } from "../schema.js"

interface Input {
  readonly cause: AIError
  readonly error: SessionError.Error
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly hook: (event: PluginHooks.Domains["session"]["retry"]) => Effect.Effect<void>
  readonly retry: boolean
  readonly untilReset?: boolean
}

// A timer this long overflows and fires at once, and doesn't count time the computer spent asleep. Short sleeps
// against the wall clock do neither.
const SLEEP_MAX = Duration.toMillis("1 minute")

export const sleepUntil = (at: number) =>
  Effect.gen(function* () {
    while (true) {
      const remaining = at - (yield* Clock.currentTimeMillis)
      if (remaining <= 0) return
      yield* Effect.sleep(Duration.millis(Math.min(remaining, SLEEP_MAX)))
    }
  })

export interface Decision {
  readonly retry: true
  readonly attempt: number
  readonly delay: number
}

export const policy = (sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const decide = yield* ModelRetry.policy
    return (input: Input) =>
      Effect.gen(function* () {
        const next = yield* decide(input)
        if (!next) return { retry: false as const }
        const event: PluginHooks.Domains["session"]["retry"] = {
          sessionID,
          agent: input.agent,
          model: input.model,
          error: input.error,
          attempt: next.attempt,
          decision: next.retry ? { retry: true, delay: next.delay } : { retry: false },
        }
        yield* input.hook(event)
        if (!event.decision.retry) return event.decision
        const normalized =
          Number.isFinite(event.decision.delay) && event.decision.delay >= 0
            ? Math.ceil(event.decision.delay)
            : next.delay
        return { retry: true as const, attempt: next.attempt, delay: normalized }
      })
  })

export const make = (bus: Bus.Interface, sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const decide = yield* policy(sessionID)
    const wait = (input: {
      readonly decision: Decision
      readonly assistantMessageID: SessionMessage.ID
      readonly error: SessionError.Error
      /** Ends the wait early when it completes. */
      readonly wake?: Effect.Effect<void>
    }) =>
      Effect.gen(function* () {
        const at = (yield* Clock.currentTimeMillis) + input.decision.delay
        yield* bus.publish(SessionEvent.RetryScheduled, {
          sessionID,
          assistantMessageID: input.assistantMessageID,
          attempt: input.decision.attempt,
          at,
          error: input.error,
        })
        yield* input.wake ? Effect.raceFirst(sleepUntil(at), input.wake) : sleepUntil(at)
      })
    return { decide, wait }
  })
