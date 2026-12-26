export * as UsageLimits from "./usage-limits.js"

import { Model } from "@hittab/schema/model"
import { Money } from "@hittab/schema/money"
import { Provider } from "@hittab/schema/provider"
import { UsageLimits } from "@hittab/schema/usage-limits"
import { makeGlobalNode, makeLocationNode } from "@hittab/util/effect/app-node"
import { httpClient } from "@hittab/util/effect/app-node-platform"
import { Context, Clock, Duration, Effect, Layer, Option, PubSub, Schema, Stream, Struct } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ConsoleAccess } from "./console-access.js"
import type { Credential } from "./credential.js"
import { Integration } from "./integration.js"
import { ProviderRefresh } from "./plugin/provider/refresh.js"

export const Info = UsageLimits.Info
export type Info = UsageLimits.Info

export class UnavailableError extends Schema.TaggedError<UnavailableError>()("UsageLimits.UnavailableError", {
  message: Schema.String,
}) {}

export interface Interface {
  /** The usage limits of the HitTab Console workspace this location is signed in to, if it is. */
  readonly get: () => Effect.Effect<Info | undefined, UnavailableError>
  /** Buys a plan or a usage reset with the workspace's saved card. */
  readonly purchase: (input: UsageLimits.PurchaseInput) => Effect.Effect<UsageLimits.Purchase, UnavailableError>
  /** What a new account gets. Asked without an account. */
  readonly welcome: () => Effect.Effect<UsageLimits.Welcome, UnavailableError>
  /** The page for saving a card, which needs no sign-in of its own. */
  readonly card: () => Effect.Effect<UsageLimits.CardPage, UnavailableError>
  /** The page for one payment that supports HitTab. */
  readonly support: (input: UsageLimits.SupportInput) => Effect.Effect<UsageLimits.CardPage, UnavailableError>
  /** Whose account a website's sign-in code opens. */
  /** Completes once a used-up plan has usage again: bought here, or seen within a minute when bought elsewhere. */
  readonly renewed: Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@hittab/UsageLimits") {}

/** Announces purchases to every location, since the one that buys is rarely the one whose session waits. */
export class Purchases extends Context.Service<Purchases, PubSub.PubSub<void>>()("@hittab/UsageLimits/Purchases") {}

export const purchasesNode = makeGlobalNode({
  service: Purchases,
  layer: Layer.effect(Purchases, PubSub.unbounded<void>()),
  deps: [],
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const integrations = yield* Integration.Service
    const http = yield* HttpClient.HttpClient
    const refreshes = yield* ProviderRefresh.Service
    const purchases = yield* Purchases
    // A Console config fetched before the workspace subscribed to Go still lacks its provider, so the first read that
    // reports Go asks the provider plugin to reload. Once a minute per workspace keeps checkout polling, which reads
    // this every few seconds, from re-fetching while Console still lags behind the purchase.
    const announced = new Map<string, number>()
    const announce = Effect.fnUntraced(function* (workspaceID: string) {
      const now = yield* Clock.currentTimeMillis
      const last = announced.get(workspaceID)
      if (last !== undefined && now - last < Duration.toMillis(Duration.minutes(1))) return
      announced.set(workspaceID, now)
      yield* refreshes.request("hittab")
    })

    const signedIn = Effect.fnUntraced(function* () {
      const connection = yield* integrations.connection.active(Integration.ID.make("hittab"))
      if (!connection) return undefined
      const credential = yield* integrations.connection
        .resolve(connection)
        .pipe(Effect.mapError((error) => new UnavailableError({ message: error.message })))
      if (!credential || credential.type === "external") return undefined
      const workspaceID = credential.metadata?.orgID
      if (typeof workspaceID !== "string") return undefined
      return { credential, workspaceID, server: ConsoleAccess.server(credential) }
    })

    const get = Effect.fn("UsageLimits.get")(function* () {
      const account = yield* signedIn()
      if (!account) return undefined
      const { credential, workspaceID, server } = account
      const [budgets, go, billing, team] = yield* Effect.all(
        [
          readBudgets(http, server, credential),
          readGo(http, server, credential, workspaceID),
          readBilling(http, server, credential, workspaceID),
          readTeam(http, server, credential),
        ],
        { concurrency: 4 },
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(15),
          orElse: () => Effect.fail(new UnavailableError({ message: "HitTab Console usage limits timed out" })),
        }),
      )
      if (go !== undefined) yield* announce(workspaceID)
      return {
        workspace: {
          id: workspaceID,
          ...(typeof credential.metadata?.orgName === "string" ? { name: credential.metadata.orgName } : {}),
          usageURL: `${server}/${workspaceID}/activity/overview`,
        },
        ...(go === undefined ? {} : { go }),
        ...(billing === undefined ? {} : { billing }),
        ...(team === undefined ? {} : { team }),
        budgets,
      }
    })

    const purchase = Effect.fn("UsageLimits.purchase")(function* (input: UsageLimits.PurchaseInput) {
      const account = yield* signedIn()
      if (!account) return yield* new UnavailableError({ message: "Sign in to HitTab first" })
      return yield* ConsoleAccess.request(http, {
        url: `${account.server}/api/billing/purchase`,
        method: "POST",
        headers: ConsoleAccess.headers(account.credential),
        body: input,
      }).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(UsageLimits.Purchase)),
        Effect.scoped,
        Effect.timeout(Duration.seconds(60)),
        Effect.mapError(
          (error) => new UnavailableError({ message: `HitTab billing is unavailable: ${error.message}` }),
        ),
        Effect.tap((bought) => (bought.status === "paid" ? PubSub.publish(purchases, undefined) : Effect.void)),
      )
    })

    const welcome = Effect.fn("UsageLimits.welcome")(() =>
      ConsoleAccess.request(http, { url: `${ConsoleAccess.defaultServer}/auth/offer`, headers: {} }).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(UsageLimits.Welcome)),
        Effect.scoped,
        Effect.timeout(Duration.seconds(10)),
        Effect.mapError((error) => new UnavailableError({ message: `HitTab is unavailable: ${error.message}` })),
      ),
    )

    const card = Effect.fn("UsageLimits.card")(function* () {
      const account = yield* signedIn()
      if (!account) return yield* new UnavailableError({ message: "Sign in to HitTab first" })
      return yield* ConsoleAccess.request(http, {
        url: `${account.server}/api/billing/card`,
        method: "POST",
        headers: ConsoleAccess.headers(account.credential),
        body: {},
      }).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(UsageLimits.CardPage)),
        Effect.scoped,
        Effect.timeout(Duration.seconds(30)),
        Effect.mapError(
          (error) => new UnavailableError({ message: `HitTab billing is unavailable: ${error.message}` }),
        ),
      )
    })

    const support = Effect.fn("UsageLimits.support")(function* (input: UsageLimits.SupportInput) {
      const account = yield* signedIn()
      if (!account) return yield* new UnavailableError({ message: "Sign in to HitTab first" })
      const answer = yield* ConsoleAccess.request(http, {
        url: `${account.server}/api/founders`,
        method: "POST",
        headers: ConsoleAccess.headers(account.credential),
        body: input,
      }).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Union([UsageLimits.CardPage, Refused]))),
        Effect.scoped,
        Effect.timeout(Duration.seconds(40)),
        Effect.mapError((error) => new UnavailableError({ message: `HitTab is unavailable: ${error.message}` })),
      )
      if ("url" in answer) return answer
      return yield* new UnavailableError({ message: answer.message })
    })

    // Not knowing (offline, signed out, no plan) reads as still used up: the reset time ends the wait anyway.
    const available = Effect.gen(function* () {
      const account = yield* signedIn()
      if (!account) return false
      const go = yield* readGo(http, account.server, account.credential, account.workspaceID)
      if (go !== undefined && !go.rolling.limited && !go.weekly.limited && !go.monthly.limited) return true
      // Credit pays once the plan is used up, and it may have been bought on the website.
      const billing = yield* readBilling(http, account.server, account.credential, account.workspaceID)
      return (billing?.credit ?? 0) > 0
    }).pipe(
      Effect.timeout(Duration.seconds(15)),
      Effect.orElseSucceed(() => false),
    )
    const renewed = Effect.raceFirst(
      Stream.fromPubSub(purchases).pipe(Stream.take(1), Stream.runDrain),
      Effect.sleep(Duration.minutes(1)).pipe(
        Effect.andThen(available),
        Effect.repeat({ until: (ready) => ready }),
        Effect.asVoid,
      ),
    )

    return Service.of({ get, purchase, welcome, card, support, renewed })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Integration.node, ProviderRefresh.node, purchasesNode, httpClient],
})

// One budget as `GET /api/policies/current-budgets` describes it.
const ConsoleBudget = Schema.Struct({
  ruleID: Schema.String,
  limitDollars: Schema.Finite,
  spentDollars: Schema.Finite,
  scope: UsageLimits.Budget.fields.scope,
  per: UsageLimits.Budget.fields.per,
  coverage: UsageLimits.Budget.fields.coverage,
  models: Schema.Array(
    Schema.Struct({
      providerID: Schema.String,
      modelID: Schema.String,
      name: Schema.String,
      spentDollars: Schema.optional(Schema.Finite),
    }),
  ),
  vendors: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  inputPriceAtLeast: Schema.optional(Schema.Finite),
  picked: Schema.Boolean,
  shared: Schema.Boolean,
  resetsAt: Schema.DateFromString,
})

const GoMeter = Schema.Struct({
  status: Schema.Literals(["ok", "rate-limited"]),
  percent: Schema.Finite,
  resetsAt: Schema.DateFromString,
})
const GoUsage = Schema.Struct({ usage: Schema.Struct({ rolling: GoMeter, weekly: GoMeter, monthly: GoMeter }) })

/** Every budget covering the member. Console refuses a service account's key with 403, and it has no budgets. */
function readBudgets(http: HttpClient.HttpClient, server: string, credential: Credential.Key | Credential.OAuth) {
  return ConsoleAccess.request(http, {
    url: `${server}/api/policies/current-budgets`,
    headers: ConsoleAccess.headers(credential),
  }).pipe(
    Effect.flatMap((response) =>
      response.status === 403
        ? Effect.succeed([])
        : HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(ConsoleBudget))),
            Effect.map((budgets) =>
              budgets.map((budget) => ({
                id: budget.ruleID,
                limit: Money.USD.make(budget.limitDollars),
                spent: Money.USD.make(budget.spentDollars),
                scope: budget.scope,
                per: budget.per,
                coverage: budget.coverage,
                models: budget.models.map((model) => ({
                  providerID: Provider.ID.make(model.providerID),
                  modelID: Model.ID.make(model.modelID),
                  name: model.name,
                  ...(model.spentDollars === undefined ? {} : { spent: Money.USD.make(model.spentDollars) }),
                })),
                vendors: budget.vendors.map((vendor) => vendor.name),
                ...(budget.inputPriceAtLeast === undefined
                  ? {}
                  : { inputPriceAtLeast: Money.USDPerMillionTokens.make(budget.inputPriceAtLeast) }),
                picked: budget.picked,
                shared: budget.shared,
                resetsAt: budget.resetsAt.getTime(),
              })),
            ),
          ),
    ),
    Effect.scoped,
    Effect.mapError(
      (error) => new UnavailableError({ message: `HitTab Console budgets are unavailable: ${error.message}` }),
    ),
  )
}

/** Why the Console said no, in words for the person. */
const Refused = Schema.Struct({ message: Schema.String })

const ConsoleBilling = Schema.Struct({ offer: Schema.NullOr(UsageLimits.Billing.mapFields(Struct.omit(["url"]))) })

/** What the workspace can buy. A Console that sells nothing, or doesn't answer, never hides the limits themselves. */
function readBilling(
  http: HttpClient.HttpClient,
  server: string,
  credential: Credential.Key | Credential.OAuth,
  workspaceID: string,
) {
  return ConsoleAccess.request(http, { url: `${server}/api/billing`, headers: ConsoleAccess.headers(credential) }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ConsoleBilling)),
    Effect.map((body) => body.offer && { ...body.offer, url: `${server}/${workspaceID}/billing` }),
    Effect.scoped,
    Effect.timeout(Duration.seconds(10)),
    Effect.option,
    Effect.map((billing) => Option.getOrUndefined(billing) ?? undefined),
  )
}

const ConsoleTeam = Schema.Struct({
  watched: Schema.Boolean,
  waiting: Schema.Boolean,
  shared: Schema.Boolean,
  company: Schema.String,
  page: Schema.String,
})

/** Whether a company can read this member's chats. An older Console has no such page, and nothing it could read. */
function readTeam(http: HttpClient.HttpClient, server: string, credential: Credential.Key | Credential.OAuth) {
  return ConsoleAccess.request(http, { url: `${server}/api/watch`, headers: ConsoleAccess.headers(credential) }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ConsoleTeam)),
    Effect.map((team) =>
      team.watched ? { company: team.company, shared: team.shared, waiting: team.waiting, url: team.page } : undefined,
    ),
    Effect.scoped,
    Effect.timeout(Duration.seconds(10)),
    Effect.orElseSucceed(() => undefined),
  )
}

/**
 * The Go allowance, from the inference API that shares the Console's origin. Go refuses (403) a workspace the member
 * doesn't subscribe to Go in, which has no allowance to show.
 */
function readGo(
  http: HttpClient.HttpClient,
  server: string,
  credential: Credential.Key | Credential.OAuth,
  workspaceID: string,
) {
  return HttpClient.withScope(http)
    .execute(
      HttpClientRequest.get(`${new URL(server).origin}/zen/go/v1/usage`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bearerToken(credential.type === "oauth" ? credential.access : credential.key),
        HttpClientRequest.setHeader("x-hittab-org-id", workspaceID),
      ),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status === 403
          ? Effect.succeed(undefined)
          : HttpClientResponse.filterStatusOk(response).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(GoUsage)),
              Effect.map((body) => ({
                rolling: meter(body.usage.rolling),
                weekly: meter(body.usage.weekly),
                monthly: meter(body.usage.monthly),
              })),
            ),
      ),
      Effect.scoped,
      Effect.mapError((error) => new UnavailableError({ message: `HitTab Go usage is unavailable: ${error.message}` })),
    )
}

function meter(value: typeof GoMeter.Type) {
  return { percent: value.percent, limited: value.status === "rate-limited", resetsAt: value.resetsAt.getTime() }
}
