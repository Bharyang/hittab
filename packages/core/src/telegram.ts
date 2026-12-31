export * as Telegram from "./telegram.js"

import { randomUUID } from "node:crypto"
import os from "node:os"
import { Cause, Clock, Context, Effect, FiberHandle, Layer, Option, Schema, Scope, Stream, SubscriptionRef } from "effect"
import { HttpClient } from "effect/http"
import { Telegram } from "@hittab/schema/telegram"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { App } from "./app.js"
import { Bus } from "./bus.js"
import { Database } from "./database/database.js"
import { Instance } from "./instance/service.js"
import { Job } from "./job.js"
import { KV } from "./kv.js"
import { LeaderLease } from "./kv/lease.js"
import { LocationServiceMap } from "./location-service-map.js"
import { Project } from "./project.js"
import { Session } from "./session.js"
import { TelegramChat } from "./telegram/chat.js"
import { TelegramRelay } from "./telegram/relay.js"

export const Info = Telegram.Info
export type Info = Telegram.Info
export const UnavailableError = TelegramRelay.UnavailableError
export type UnavailableError = TelegramRelay.UnavailableError

type State =
  | { readonly status: "off" }
  | { readonly status: "waiting"; readonly device: string; readonly url: string; readonly expires: number }
  | { readonly status: "linked"; readonly link: TelegramChat.Link; readonly problem?: string }

export interface Interface {
  readonly info: () => Effect.Effect<Info>
  /** The same, once it isn't what it was, or after a while. */
  readonly changed: () => Effect.Effect<Info>
  /** Makes a new code to scan. Whoever was connected is disconnected. */
  readonly link: () => Effect.Effect<Info, UnavailableError>
  readonly unlink: () => Effect.Effect<Info>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/Telegram") {}

const KEY = "telegram:link"
const HOLD = "20 seconds"
/** Two processes can share one database. Only one of them may act on a message. */
const LEASE = 60_000
const decode = Schema.decodeUnknownOption(TelegramChat.Link)
const encode = Schema.encodeSync(TelegramChat.Link)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const kv = yield* KV.Service
    const scope = yield* Scope.Scope
    const http = yield* HttpClient.HttpClient
    const relay = TelegramRelay.make(http)
    const saved = decode(yield* kv.get(KEY))
    const state = yield* SubscriptionRef.make<State>(
      Option.isSome(saved) ? { status: "linked", link: saved.value } : { status: "off" },
    )
    const loop = yield* FiberHandle.make()
    const database = yield* Database.Service
    const owner = randomUUID()
    let leading = false

    const set = Effect.fnUntraced(function* (next: State) {
      if (next.status === "linked") yield* kv.set(KEY, encode(next.link))
      if (next.status === "off") yield* kv.remove(KEY)
      yield* SubscriptionRef.set(state, next)
    })
    const save = Effect.fnUntraced(function* (change: (link: TelegramChat.Link) => TelegramChat.Link) {
      const now = yield* SubscriptionRef.get(state)
      if (now.status === "linked") yield* set({ ...now, link: change(now.link) })
    })

    /** Another process may have connected again meanwhile. That connection isn't ours to end. */
    const gone = Effect.gen(function* () {
      const now = yield* SubscriptionRef.get(state)
      const latest = Option.getOrUndefined(decode(yield* kv.get(KEY)))
      if (latest && now.status === "linked" && latest.device !== now.link.device)
        return yield* set({ status: "linked", link: latest })
      yield* set({ status: "off" })
    })

    const chat = TelegramChat.make({
      app: yield* App.Service,
      http,
      bus: yield* Bus.Service,
      sessions: yield* Session.Service,
      instances: yield* Instance.Service,
      locations: yield* LocationServiceMap.Service,
      projects: yield* Project.Service,
      jobs: yield* Job.Service,
      relay,
      scope,
      link: SubscriptionRef.get(state).pipe(Effect.map((x) => (x.status === "linked" && leading ? x.link : undefined))),
      save,
      gone: Effect.suspend(() => gone),
    })

    const lease = (device: string) =>
      LeaderLease.make({ key: `telegram:leader:${device}`, owner, ttl: LEASE }).pipe(
        Effect.provideService(Database.Service, database),
      )
    const claim = Effect.fnUntraced(function* (device: string) {
      const held = yield* lease(device)
      return yield* held.claim(yield* Clock.currentTimeMillis)
    })
    const current = SubscriptionRef.get(state).pipe(
      Effect.map((x) => (x.status === "waiting" ? x.device : x.status === "linked" ? x.link.device : undefined)),
    )
    const giveUp = Effect.gen(function* () {
      const device = yield* current
      const held = device && leading ? yield* lease(device) : undefined
      leading = false
      if (held) yield* held.release
    })
    /** A long job for one message must not look like a dead process. */
    const heartbeat = current.pipe(
      Effect.flatMap((device) => (device && leading ? claim(device) : Effect.void)),
      Effect.delay(LEASE / 3),
      Effect.forever,
    )

    /** Fetches messages for as long as this computer is connected or shows a code. */
    const poll = Effect.gen(function* () {
      let failures = 0
      while (true) {
        const now = yield* SubscriptionRef.get(state)
        if (now.status === "off") return
        const device = now.status === "waiting" ? now.device : now.link.device
        if (!(yield* claim(device))) {
          leading = false
          yield* Effect.sleep("5 seconds")
          continue
        }
        if (!leading) {
          leading = true
          // The process that had it before may have done more.
          const latest = Option.getOrUndefined(decode(yield* kv.get(KEY)))
          if (now.status === "linked" && latest) yield* SubscriptionRef.set(state, { status: "linked", link: latest })
          continue
        }
        const polled = yield* relay.poll(device, now.status === "linked" ? now.link.after : 0).pipe(Effect.result)
        if (polled._tag === "Failure") {
          if (polled.failure._tag === "TelegramRelay.GoneError") {
            yield* gone
            continue
          }
          failures++
          // One missed answer is ordinary, such as when the website restarts.
          if (now.status === "linked" && failures > 1) yield* set({ ...now, problem: polled.failure.message })
          yield* Effect.sleep(Math.min(2_000 * 2 ** failures, 60_000))
          continue
        }
        failures = 0
        const { status, person, updates, wait } = polled.success
        if (now.status === "waiting" && status === "linked")
          yield* set({ status: "linked", link: { device, person, after: 0 } })
        if (now.status === "linked" && now.problem) yield* set({ status: "linked", link: now.link })
        for (const update of updates) {
          // Saved first: after a crash, a message is lost rather than done twice.
          yield* save((link) => ({ ...link, after: update.seq }))
          yield* chat.handle(update)
        }
        if (wait > 0) yield* Effect.sleep(wait)
      }
    }).pipe(
      Effect.raceFirst(heartbeat),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError("Telegram stopped", { cause }),
      ),
    )

    const shown = (now: State): Info => {
      if (now.status === "off") return { status: "off" }
      if (now.status === "waiting") return { status: "waiting", url: now.url, expires: now.expires }
      return {
        status: "linked",
        person: now.link.person,
        computer: os.hostname(),
        ...(now.problem && { problem: now.problem }),
      }
    }

    yield* Effect.addFinalizer(() => giveUp)
    yield* chat.watch.pipe(Effect.forkScoped({ startImmediately: true }))
    yield* chat.news.pipe(Effect.forkScoped)
    if (Option.isSome(saved)) yield* FiberHandle.run(loop, poll)

    return Service.of({
      info: () => SubscriptionRef.get(state).pipe(Effect.map(shown)),
      changed: Effect.fn("Telegram.changed")(function* () {
        const before = JSON.stringify(shown(yield* SubscriptionRef.get(state)))
        yield* SubscriptionRef.changes(state).pipe(
          Stream.filter((x) => JSON.stringify(shown(x)) !== before),
          Stream.runHead,
          Effect.timeoutOption(HOLD),
        )
        return shown(yield* SubscriptionRef.get(state))
      }),
      link: Effect.fn("Telegram.link")(function* () {
        const made = yield* relay.link(os.hostname()).pipe(
          Effect.catchTag("TelegramRelay.GoneError", () =>
            Effect.fail(new UnavailableError({ message: "HitTab's website gave no code. Try again." })),
          ),
        )
        const before = yield* SubscriptionRef.get(state)
        if (before.status === "linked") yield* relay.unlink(before.link.device).pipe(Effect.ignore)
        yield* giveUp
        yield* kv.remove(KEY)
        yield* set({ status: "waiting", device: made.device, url: made.url, expires: made.expires })
        yield* FiberHandle.run(loop, poll)
        return shown(yield* SubscriptionRef.get(state))
      }),
      unlink: Effect.fn("Telegram.unlink")(function* () {
        const before = yield* SubscriptionRef.get(state)
        yield* FiberHandle.clear(loop)
        yield* giveUp
        yield* set({ status: "off" })
        const device = before.status === "waiting" ? before.device : before.status === "linked" && before.link.device
        if (device) yield* relay.unlink(device).pipe(Effect.ignore, Effect.forkIn(scope))
        return shown(yield* SubscriptionRef.get(state))
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    App.node,
    Bus.node,
    Database.node,
    httpClient,
    Instance.node,
    Job.node,
    KV.node,
    LocationServiceMap.node,
    Project.node,
    Session.node,
  ],
})
