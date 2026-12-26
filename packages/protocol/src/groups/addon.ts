import { Addon } from "@hittab/schema/addon"
import { Location } from "@hittab/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError, ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const AddonGroup = HttpApiGroup.make("server.addon")
  .add(
    HttpApiEndpoint.get("addon.list", "/api/experimental/addon", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Addon.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.addon.list",
          summary: "List add-ons",
          description:
            "List the add-ons installed from GitHub. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("addon.inspect", "/api/experimental/addon/inspect", {
      query: LocationQuery,
      payload: Schema.Struct({ source: Schema.String }),
      success: Location.response(Addon.Info),
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.addon.inspect",
          summary: "Inspect an add-on",
          description:
            "Read what a GitHub repository's plugin holds without installing it. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("addon.install", "/api/experimental/addon/install", {
      query: LocationQuery,
      payload: Schema.Struct({ source: Schema.String, commit: Addon.Commit }),
      success: Location.response(Addon.Info),
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.addon.install",
          summary: "Install an add-on",
          description:
            "Install a GitHub plugin's skills and MCP servers for every project, at the commit that was inspected. Hooks are never installed. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.delete("addon.remove", "/api/experimental/addon/:addonID", {
      params: { addonID: Addon.ID },
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.addon.remove",
          summary: "Remove an add-on",
          description:
            "Remove an add-on's skills and MCP servers. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "addon", description: "Experimental add-on routes." }))
