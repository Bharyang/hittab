import { Snapshot } from "@hittab/core/snapshot"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const SnapshotHandler = HttpApiBuilder.group(Api, "server.snapshot", (handlers) =>
  handlers.handle("snapshot.status", () => response(Snapshot.Service.use((snapshot) => snapshot.status()))),
)
