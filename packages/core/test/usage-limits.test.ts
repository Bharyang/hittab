import { expect } from "bun:test"
import { Credential } from "@hittab/core/credential"
import { Integration } from "@hittab/core/integration"
import { ProviderRefresh } from "@hittab/core/plugin/provider/refresh"
import { UsageLimits } from "@hittab/core/usage-limits"
import { Model } from "@hittab/schema/model"
import { Money } from "@hittab/schema/money"
import { Provider } from "@hittab/schema/provider"
import { Effect, Exit, Fiber, Layer, PubSub } from "effect"
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { testEffect } from "./lib/effect"

const it = testEffect(Layer.empty)

const unused = () => Effect.die("unused")

const signedIn = Credential.OAuth.make({
  type: "oauth",
  methodID: Integration.MethodID.make("device"),
  access: "console-access",
  refresh: "console-refresh",
  expires: 1,
  metadata: { server: "https://dev.hittab.com/console", orgID: "wrk_anomaly", orgName: "Anomaly" },
})

const budget = {
  policyID: "policy_engineering",
  ruleID: "rule_astra",
  limitDollars: 20,
  spentDollars: 15,
  scope: "each",
  per: "model",
  modelCount: 1,
  coverage: "models",
  models: [
    {
      providerID: "hittab",
      connectionID: "conn_managed",
      modelID: "gpt-6-astra",
      name: "GPT-6 Astra",
      spentDollars: 15,
    },
  ],
  vendors: [{ id: "openai", name: "OpenAI" }],
  inputPriceAtLeast: 3,
  picked: false,
  shared: false,
  resetsAt: "2026-11-01T00:00:00.000Z",
}

const meter = (status: string, percent: number) => ({ status, percent, resetsAt: "2026-10-24T17:00:00.000Z" })

const goUsage = {
  usage: { rolling: meter("ok", 42), weekly: meter("ok", 18), monthly: meter("rate-limited", 100) },
}

/** Usage limits for a location whose active HitTab Console connection resolves to `credential`. */
const withLimits = <A, E>(
  credential: Credential.Value | undefined,
  respond: (url: string) => Response,
  input: {
    /** Every Console and inference request the limits made. */
    readonly requests?: HttpClientRequest.HttpClientRequest[]
    /** Every provider config reload the limits asked for. */
    readonly refreshes?: string[]
  },
  body: (limits: UsageLimits.Interface) => Effect.Effect<A, E>,
) => {
  const requests = input.requests ?? []
  const refreshes = input.refreshes ?? []
  return Effect.flatMap(UsageLimits.Service, body).pipe(
    Effect.provide(
      UsageLimits.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.effect(UsageLimits.Purchases, PubSub.unbounded<void>()),
            Layer.mock(Integration.Service, {
              revision: () => 0,
              get: unused,
              connection: {
                active: () =>
                  Effect.succeed(
                    credential && {
                      type: "credential" as const,
                      id: Credential.ID.make("console"),
                      label: "Anomaly",
                      method: "oauth" as const,
                    },
                  ),
                resolve: () => Effect.succeed(credential),
                key: unused,
                external: unused,
                activate: unused,
                remove: unused,
                status: unused,
              },
              oauth: { connect: unused, status: unused, complete: unused, cancel: unused },
              command: { connect: unused, status: unused, cancel: unused },
            }),
            Layer.merge(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
                  Effect.sync(() => {
                    requests.push(request)
                    return HttpClientResponse.fromWeb(request, respond(request.url))
                  }),
                ),
              ),
              Layer.mock(ProviderRefresh.Service, {
                register: () => Effect.void,
                request: (integrationID) =>
                  Effect.sync(() => {
                    refreshes.push(integrationID)
                  }),
              }),
            ),
          ),
        ),
      ),
    ),
  )
}

/** Reads usage limits once. */
const read = (
  credential: Credential.Value | undefined,
  respond: (url: string) => Response,
  requests: HttpClientRequest.HttpClientRequest[] = [],
  refreshes: string[] = [],
) => withLimits(credential, respond, { requests, refreshes }, (limits) => limits.get())

it.effect("reads the member's Go allowance and budgets from the Console they signed in to", () =>
  Effect.gen(function* () {
    const requests: HttpClientRequest.HttpClientRequest[] = []
    const refreshes: string[] = []
    const limits = yield* read(
      signedIn,
      (url) => (url.endsWith("/zen/go/v1/usage") ? Response.json(goUsage) : Response.json([budget])),
      requests,
      refreshes,
    )

    expect(limits).toEqual({
      workspace: {
        id: "wrk_anomaly",
        name: "Anomaly",
        usageURL: "https://dev.hittab.com/console/wrk_anomaly/activity/overview",
      },
      go: {
        rolling: { percent: 42, limited: false, resetsAt: Date.parse("2026-10-24T17:00:00.000Z") },
        weekly: { percent: 18, limited: false, resetsAt: Date.parse("2026-10-24T17:00:00.000Z") },
        monthly: { percent: 100, limited: true, resetsAt: Date.parse("2026-10-24T17:00:00.000Z") },
      },
      budgets: [
        {
          id: "rule_astra",
          limit: Money.USD.make(20),
          spent: Money.USD.make(15),
          scope: "each",
          per: "model",
          coverage: "models",
          models: [
            {
              providerID: Provider.ID.make("hittab"),
              modelID: Model.ID.make("gpt-6-astra"),
              name: "GPT-6 Astra",
              spent: Money.USD.make(15),
            },
          ],
          vendors: ["OpenAI"],
          inputPriceAtLeast: Money.USDPerMillionTokens.make(3),
          picked: false,
          shared: false,
          resetsAt: Date.parse("2026-11-01T00:00:00.000Z"),
        },
      ],
    })
    // A Go allowance is what the provider config may still lack, so the read asks for a reload.
    expect(refreshes).toEqual(["hittab"])
    // Console reads the workspace from x-org-id; inference, which serves Go, from x-hittab-org-id.
    expect(
      requests
        .map((request) => ({
          url: request.url,
          authorization: request.headers.authorization,
          workspace: Object.entries(request.headers).filter(([name]) => name.endsWith("org-id")),
        }))
        .toSorted((a, b) => a.url.localeCompare(b.url)),
    ).toEqual([
      {
        url: "https://dev.hittab.com/console/api/billing",
        authorization: "Bearer console-access",
        workspace: [["x-org-id", "wrk_anomaly"]],
      },
      {
        url: "https://dev.hittab.com/console/api/policies/current-budgets",
        authorization: "Bearer console-access",
        workspace: [["x-org-id", "wrk_anomaly"]],
      },
      {
        url: "https://dev.hittab.com/console/api/watch",
        authorization: "Bearer console-access",
        workspace: [["x-org-id", "wrk_anomaly"]],
      },
      {
        url: "https://dev.hittab.com/zen/go/v1/usage",
        authorization: "Bearer console-access",
        workspace: [["x-hittab-org-id", "wrk_anomaly"]],
      },
    ])
  }),
)

it.effect("asks for a config reload once a minute while Console reports Go", () =>
  Effect.gen(function* () {
    const refreshes: string[] = []
    yield* withLimits(
      signedIn,
      (url) => (url.endsWith("/current-budgets") ? Response.json([]) : Response.json(goUsage)),
      { refreshes },
      (limits) =>
        Effect.gen(function* () {
          yield* limits.get()
          yield* TestClock.adjust("30 seconds")
          yield* limits.get()
          expect(refreshes).toEqual(["hittab"])
          yield* TestClock.adjust("31 seconds")
          yield* limits.get()
        }),
    )

    expect(refreshes).toEqual(["hittab", "hittab"])
  }),
)

it.effect("has no Go allowance or budgets to show where Console refuses them", () =>
  Effect.gen(function* () {
    // Go refuses a workspace without the member's subscription; Console refuses budgets to a service account's key.
    const requests: HttpClientRequest.HttpClientRequest[] = []
    const refreshes: string[] = []
    const limits = yield* read(
      signedIn,
      () => Response.json({ type: "error" }, { status: 403 }),
      requests,
      refreshes,
    )

    expect(limits).toEqual({
      workspace: {
        id: "wrk_anomaly",
        name: "Anomaly",
        usageURL: "https://dev.hittab.com/console/wrk_anomaly/activity/overview",
      },
      budgets: [],
    })
    // Without Go there is no subscription for the cached config to have missed.
    expect(refreshes).toEqual([])
  }),
)

it.effect("has nothing to show for a location that isn't signed in to HitTab Console", () =>
  Effect.gen(function* () {
    expect(yield* read(undefined, () => Response.json([budget]))).toBeUndefined()
  }),
)

it.effect("reports a Console that can't answer as unavailable", () =>
  Effect.gen(function* () {
    // Go has nothing to show, so only the Console's failure can fail the read.
    const exit = yield* read(signedIn, (url) =>
      url.endsWith("/current-budgets")
        ? new Response("upstream down", { status: 502 })
        : Response.json({ type: "error" }, { status: 403 }),
    ).pipe(Effect.exit)

    expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
      value: { _tag: "UsageLimits.UnavailableError" },
    })
  }),
)

it.effect("reads what the workspace can buy and buys it with the price shown", () => {
  const requests: HttpClientRequest.HttpClientRequest[] = []
  const offer = {
    plan: { id: "pln_pro", name: "Pro" },
    reset: { cents: 500 },
    upgrade: null,
    card: { brand: "Visa", last4: "4242" },
    canBuy: true,
    test: true,
  }
  const respond = (url: string) => {
    if (url.endsWith("/api/billing")) return Response.json({ offer, page: "https://elsewhere.test" })
    if (url.endsWith("/api/billing/purchase")) return Response.json({ status: "paid" })
    return url.endsWith("/usage") ? Response.json(goUsage) : Response.json([])
  }
  return withLimits(signedIn, respond, { requests }, (limits) =>
    Effect.gen(function* () {
      // The page is always on the signed-in Console, whatever its answer says.
      expect((yield* limits.get())?.billing).toEqual({
        ...offer,
        url: "https://dev.hittab.com/console/wrk_anomaly/billing",
      })
      expect(yield* limits.purchase({ kind: "reset", cents: 500, request: "press" })).toEqual({ status: "paid" })
      const sent = requests.at(-1)!
      expect([sent.method, sent.url]).toEqual(["POST", "https://dev.hittab.com/console/api/billing/purchase"])
      expect(sent.headers["x-org-id"]).toBe("wrk_anomaly")
    }),
  )
})

it.effect("notices within a minute that a used-up plan has usage again", () => {
  let status = "rate-limited"
  return withLimits(
    signedIn,
    () => Response.json({ usage: { rolling: meter(status, 100), weekly: meter("ok", 1), monthly: meter("ok", 1) } }),
    {},
    (limits) =>
      Effect.gen(function* () {
        const waiting = yield* limits.renewed.pipe(Effect.forkChild({ startImmediately: true }))
        yield* TestClock.adjust("5 minutes")
        expect(waiting.pollUnsafe()).toBeUndefined()
        status = "ok"
        yield* TestClock.adjust("1 minute")
        yield* Fiber.join(waiting)
      }),
  )
})

it.effect("notices credit bought on the website while the plan is still used up", () => {
  let credit = 0
  return withLimits(
    signedIn,
    (url) =>
      url.endsWith("/api/billing")
        ? Response.json({
            offer: { plan: null, reset: null, upgrade: null, plans: [], card: null, credit, canBuy: true, test: true },
          })
        : Response.json({
            usage: { rolling: meter("rate-limited", 100), weekly: meter("ok", 1), monthly: meter("ok", 1) },
          }),
    {},
    (limits) =>
      Effect.gen(function* () {
        const waiting = yield* limits.renewed.pipe(Effect.forkChild({ startImmediately: true }))
        yield* TestClock.adjust("5 minutes")
        expect(waiting.pollUnsafe()).toBeUndefined()
        credit = 1000
        yield* TestClock.adjust("1 minute")
        yield* Fiber.join(waiting)
      }),
  )
})

it.effect("ends the wait at once when more usage is bought, and not when the card is declined", () => {
  let status = "declined"
  return withLimits(
    signedIn,
    () => Response.json(status === "declined" ? { status, message: "No" } : { status }),
    {},
    (limits) =>
      Effect.gen(function* () {
        const waiting = yield* limits.renewed.pipe(Effect.forkChild({ startImmediately: true }))
        yield* Effect.yieldNow
        yield* limits.purchase({ kind: "reset", cents: 500, request: "one" })
        yield* Effect.yieldNow
        expect(waiting.pollUnsafe()).toBeUndefined()
        status = "paid"
        yield* limits.purchase({ kind: "reset", cents: 500, request: "two" })
        yield* Fiber.join(waiting)
      }),
  )
})
