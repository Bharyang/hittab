import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { UsageLimits } from "@hittab/core/usage-limits"
import { Money } from "@hittab/schema/money"
import { makeLocationNode } from "@hittab/util/effect/app-node"
import { Effect, Layer } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const unused = () => Effect.die("not used by this test")

/** Calls a usage endpoint of a location on a server whose UsageLimits answers with `limits`. */
const request = (limits: Partial<UsageLimits.Interface>, endpoint = "limits", body?: unknown) =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("hittab-usage-endpoint-")))
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))
    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {
        overrides: [
          UsageLimits.node.replace(
            makeLocationNode({
              service: UsageLimits.Service,
              layer: Layer.succeed(UsageLimits.Service, UsageLimits.Service.of({ get: unused, purchase: unused, welcome: unused, card: unused, support: unused, link: unused, renewed: unused(), ...limits })),
              deps: [],
            }),
          ),
        ],
      },
    )
    const url = new URL(`/api/experimental/usage/${endpoint}`, "http://hittab.local")
    url.searchParams.set("location[directory]", tmp.path)
    const response = yield* Effect.promise(() => 
      handler(
        new Request(
          url,
          body === undefined
            ? undefined
            : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        ),
      ),
    )
    return { status: response.status, body: yield* Effect.promise(() => response.json()) }
  })

it.live("returns the usage limits of the HitTab Console workspace a location is signed in to", () =>
  Effect.gen(function* () {
    const limits: UsageLimits.Info = {
      workspace: { id: "wrk_anomaly", usageURL: "https://hittab.com/console/wrk_anomaly/activity/overview" },
      budgets: [
        {
          id: "rule_monthly",
          limit: Money.USD.make(50),
          spent: Money.USD.make(12.5),
          scope: "each",
          per: "set",
          coverage: "all",
          models: [],
          vendors: [],
          picked: false,
          shared: false,
          resetsAt: 1793491200000,
        },
      ],
    }
    const result = yield* request({ get: () => Effect.succeed(limits) })

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ data: limits })
  }),
)

it.live("returns null for a location that isn't signed in to HitTab Console", () =>
  Effect.gen(function* () {
    const result = yield* request({ get: () => Effect.succeed(undefined) })

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ data: null })
  }),
)

it.live("reports usage limits Console can't provide as unavailable", () =>
  Effect.gen(function* () {
    const result = yield* request({
      get: () => Effect.fail(new UsageLimits.UnavailableError({ message: "HitTab Console budgets are unavailable" })),
    })

    expect(result.status).toBe(503)
    expect(result.body).toMatchObject({ message: "HitTab Console budgets are unavailable", service: "hittab" })
  }),
)

it.live("buys usage with the price that was shown and says how the payment went", () =>
  Effect.gen(function* () {
    const order = { kind: "reset", cents: 500, request: "req_once" }
    const seen: unknown[] = []
    const result = yield* request(
      {
        purchase: (input) =>
          Effect.sync(() => {
            seen.push(input)
            return { status: "declined" as const, message: "Your card was declined." }
          }),
      },
      "purchase",
      order,
    )

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ data: { status: "declined", message: "Your card was declined." } })
    expect(seen).toEqual([order])
  }),
)
