import { Location } from "@hittab/schema/location"
import { Secret } from "@hittab/schema/secret"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const SecretGroup = HttpApiGroup.make("server.secret")
  .add(
    HttpApiEndpoint.get("secret.list", "/api/experimental/secret", {
      query: LocationQuery,
      success: Location.response(Secret.List),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.secret.list",
          summary: "List secrets",
          description:
            "Return the names of the project's secrets. Values are never returned. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.put("secret.set", "/api/experimental/secret/:name", {
      params: { name: Secret.Name },
      query: LocationQuery,
      payload: Schema.Struct({ value: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.secret.set",
          summary: "Save a secret",
          description:
            "Save a secret that commands in the project read as an environment variable. Its value is hidden from the AI and the chat. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.delete("secret.remove", "/api/experimental/secret/:name", {
      params: { name: Secret.Name },
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.secret.remove",
          summary: "Remove a secret",
          description:
            "Delete one of the project's secrets from this computer. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "secret", description: "Experimental secret routes." }))
