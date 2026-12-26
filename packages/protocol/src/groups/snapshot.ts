import { Location } from "@hittab/schema/location"
import { Snapshot } from "@hittab/schema/snapshot"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const SnapshotGroup = HttpApiGroup.make("server.snapshot")
  .add(
    HttpApiEndpoint.get("snapshot.status", "/api/experimental/snapshot/status", {
      query: LocationQuery,
      success: Location.response(Snapshot.Status),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.snapshot.status",
          summary: "Get undo status",
          description:
            "Whether file changes can be undone in this location, and which files are too large to be covered. Experimental: may change without compatibility guarantees.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "snapshot", description: "Experimental undo routes." }))
