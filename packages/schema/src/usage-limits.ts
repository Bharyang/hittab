export * as UsageLimits from "./usage-limits.js"

import { Schema } from "effect"
import { Model } from "./model.js"
import { Money } from "./money.js"
import { Provider } from "./provider.js"
import { optional } from "./schema.js"

const Percent = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
const Instant = Schema.Finite.annotate({ description: "Milliseconds since the Unix epoch" })

/** One window of the HitTab Go allowance. */
export interface Meter extends Schema.Schema.Type<typeof Meter> {}
export const Meter = Schema.Struct({
  /** How much of the window's allowance is used. */
  percent: Percent,
  /** Go refuses requests until the window resets. */
  limited: Schema.Boolean,
  resetsAt: Instant,
}).annotate({ identifier: "UsageLimits.Meter" })

/** The HitTab Go allowance of a workspace the member subscribes to Go in. */
export interface Go extends Schema.Schema.Type<typeof Go> {}
export const Go = Schema.Struct({
  rolling: Meter,
  weekly: Meter,
  monthly: Meter,
}).annotate({ identifier: "UsageLimits.Go" })

/** A model a budget covers, by the IDs HitTab knows it by. */
export interface BudgetModel extends Schema.Schema.Type<typeof BudgetModel> {}
export const BudgetModel = Schema.Struct({
  providerID: Provider.ID,
  modelID: Model.ID,
  name: Schema.String,
  /** What a per-model budget's member has spent on this model this month. */
  spent: Money.USD.pipe(optional),
}).annotate({ identifier: "UsageLimits.BudgetModel" })

/** A monthly spend limit the HitTab Console workspace sets on the member. */
export interface Budget extends Schema.Schema.Type<typeof Budget> {}
export const Budget = Schema.Struct({
  id: Schema.String,
  limit: Money.USD,
  /** The member's spend this month, or the pooled spend of a combined budget; per model, the most on one model. */
  spent: Money.USD,
  /** `each` limits every member separately; `combined` pools everyone's spend against one limit. */
  scope: Schema.Literals(["each", "combined"]),
  /** `set` counts spend across the budget's models; `model` limits each model separately. */
  per: Schema.Literals(["set", "model"]),
  /** `all` covers every model and billable service; `models` covers only `models`. */
  coverage: Schema.Literals(["all", "models"]),
  models: Schema.Array(BudgetModel),
  /** The vendors whose models the budget counts, by name; empty when it doesn't count by vendor. */
  vendors: Schema.Array(Schema.String),
  /** The input price per 1M tokens from which the budget counts a model, when it sets one. */
  inputPriceAtLeast: Money.USDPerMillionTokens.pipe(optional),
  /** The budget counts models picked one by one, rather than by vendor or price. */
  picked: Schema.Boolean,
  /** Everyone in the workspace pools spend against it, so reaching it pauses model use for all of them. */
  shared: Schema.Boolean,
  resetsAt: Instant,
}).annotate({ identifier: "UsageLimits.Budget" })

/** A company whose admins can read this member's chats, as the member agreed. */
export interface Team extends Schema.Schema.Type<typeof Team> {}
export const Team = Schema.Struct({
  company: Schema.String,
  /** Teammates can read them too. */
  shared: Schema.Boolean,
  /** The member still has to read about it before the company's AI works. */
  waiting: Schema.Boolean,
  /** Where the member sees what others see. */
  url: Schema.String,
}).annotate({ identifier: "UsageLimits.Team" })

/** What the workspace can buy to keep going, charged to its saved card. */
export interface Billing extends Schema.Schema.Type<typeof Billing> {}
export const Billing = Schema.Struct({
  plan: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** Resetting a used up allowance now; null while there is usage left. */
  reset: Schema.NullOr(Schema.Struct({ cents: Schema.Int })),
  /** The next larger plan, at what it costs today. */
  upgrade: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String, cents: Schema.Int })),
  /** Every plan on sale, cheapest first. */
  plans: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      /** What it costs each month. */
      price: Schema.Int,
      /** What moving to it costs today; null for the current plan and smaller ones. */
      cents: Schema.NullOr(Schema.Int),
    }),
  ).pipe(optional),
  card: Schema.NullOr(Schema.Struct({ brand: Schema.String, last4: Schema.String })),
  /** What is left of the workspace's free or bought credit, in US cents. Only admins are told. */
  credit: Schema.Int.pipe(optional),
  /** Amounts of credit on sale, and what is left of each after the card fee, in US cents. */
  credits: Schema.Array(Schema.Struct({ cents: Schema.Int, get: Schema.Int })).pipe(optional),
  /** Credit pays exactly what the AI companies charge. */
  atCost: Schema.Boolean.pipe(optional),
  /** Only workspace admins can spend. */
  canBuy: Schema.Boolean,
  /** Practice payments, which move no money. */
  test: Schema.Boolean,
  /** Where the card and the plan are managed. */
  url: Schema.String,
}).annotate({ identifier: "UsageLimits.Billing" })

export interface PurchaseInput extends Schema.Schema.Type<typeof PurchaseInput> {}
export const PurchaseInput = Schema.Struct({
  kind: Schema.Literals(["plan", "reset", "credit"]),
  /** The plan to buy, or the credit in US cents. */
  item: Schema.String.pipe(optional),
  /** The price the person was shown. Nothing is charged when it is no longer the price. */
  cents: Schema.Int,
  /** Names one press of the button, so sending it again never charges again. */
  request: Schema.NonEmptyString,
}).annotate({ identifier: "UsageLimits.PurchaseInput" })

export interface Purchase extends Schema.Schema.Type<typeof Purchase> {}
export const Purchase = Schema.Struct({
  /** `card` means no card is saved yet, and `pending` that the bank hasn't answered. */
  status: Schema.Literals(["paid", "pending", "card", "declined"]),
  message: Schema.String.pipe(optional),
}).annotate({ identifier: "UsageLimits.Purchase" })

export interface Welcome extends Schema.Schema.Type<typeof Welcome> {}
export const Welcome = Schema.Struct({
  /** What a new account gets for free, in US cents. Zero when nothing is given. */
  credit: Schema.Int,
  signups: Schema.Boolean,
  /** Founding membership: one payment that supports HitTab. Amounts are in US cents. */
  founders: Schema.Struct({
    open: Schema.Boolean,
    places: Schema.Int,
    left: Schema.Int,
    minimum: Schema.Int,
    maximum: Schema.Int,
    /** From this amount a logo is shown on the website. */
    logo: Schema.Int,
  }).pipe(optional),
}).annotate({ identifier: "UsageLimits.Welcome" })

export interface SupportInput extends Schema.Schema.Type<typeof SupportInput> {}
export const SupportInput = Schema.Struct({
  cents: Schema.Int,
  name: Schema.String,
  /** Whether the name may be shown on the website. */
  public: Schema.Boolean,
}).annotate({ identifier: "UsageLimits.SupportInput" })

export interface CardPage extends Schema.Schema.Type<typeof CardPage> {}
export const CardPage = Schema.Struct({
  /** The card company's page where the card is typed in. */
  url: Schema.String,
}).annotate({ identifier: "UsageLimits.CardPage" })

/** The usage limits of the HitTab Console workspace a location is signed in to. */
export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  workspace: Schema.Struct({
    id: Schema.String,
    name: Schema.String.pipe(optional),
    /** The member's usage page in HitTab Console. */
    usageURL: Schema.String,
  }),
  go: Go.pipe(optional),
  billing: Billing.pipe(optional),
  team: Team.pipe(optional),
  budgets: Schema.Array(Budget),
}).annotate({ identifier: "UsageLimits.Info" })
