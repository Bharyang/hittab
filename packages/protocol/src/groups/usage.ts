import { Location } from "@hittab/schema/location"
import { UsageLimits } from "@hittab/schema/usage-limits"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const UsageGroup = HttpApiGroup.make("server.usage")
  .add(
    HttpApiEndpoint.get("usage.limits", "/api/experimental/usage/limits", {
      query: LocationQuery,
      success: Location.response(Schema.NullOr(UsageLimits.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.limits",
          summary: "Get usage limits",
          description:
            "Return the HitTab Go allowance and Console budgets of the HitTab Console workspace the location is signed in to, or null when it isn't signed in.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("usage.purchase", "/api/experimental/usage/purchase", {
      query: LocationQuery,
      payload: UsageLimits.PurchaseInput,
      success: Location.response(UsageLimits.Purchase),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.purchase",
          summary: "Buy usage",
          description:
            "Buy a plan or a usage reset with the card saved in the HitTab Console workspace the location is signed in to. Nothing is charged when the price sent is no longer the price. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("usage.welcome", "/api/experimental/usage/welcome", {
      query: LocationQuery,
      success: Location.response(UsageLimits.Welcome),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.welcome",
          summary: "Get the offer for new accounts",
          description:
            "Return the free credit a new HitTab account gets, and whether accounts can be made. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("usage.card", "/api/experimental/usage/card", {
      query: LocationQuery,
      success: Location.response(UsageLimits.CardPage),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.card",
          summary: "Start saving a card",
          description:
            "Return the card company's page for saving a card to the HitTab Console workspace the location is signed in to. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("usage.support", "/api/experimental/usage/support", {
      query: LocationQuery,
      payload: UsageLimits.SupportInput,
      success: Location.response(UsageLimits.CardPage),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.support",
          summary: "Become a founding member",
          description:
            "Return the card company's page for one payment that supports HitTab, made by the account the location is signed in to. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("usage.link", "/api/experimental/usage/link", {
      query: LocationQuery,
      payload: UsageLimits.LinkInput,
      success: Location.response(UsageLimits.Link),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.link",
          summary: "Check a sign-in link",
          description:
            "Return whose account the HitTab website's one-time sign-in code belongs to, without using the code up. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "usage",
      description: "Experimental usage limit routes.",
    }),
  )
