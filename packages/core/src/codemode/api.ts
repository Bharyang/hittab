export * as CodeModeApi from "./api.js"

import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { Context, Effect, Layer } from "effect"

export interface Interface {
  readonly fetch: (request: Request) => Effect.Effect<Response, Error>
}

/** Sends a Code Mode `hittab://` request to this process's HitTab API. The server provides the real one. */
export class Service extends Context.Service<Service, Interface>()("@hittab/CodeModeApi") {}

const failing = (message: string): Interface => ({ fetch: () => Effect.fail(new Error(message)) })

export const unavailable = failing("hittab:// URLs are unavailable in this environment.")

export const disabled = failing(
  'hittab:// URLs are off. In a local or dev build, enable them with HITTAB_FLAGS=hittab_api or "experimental": { "hittab_api": true }.',
)

export const node = makeGlobalNode({
  service: Service,
  layer: Layer.succeed(Service, unavailable),
  deps: [],
})

/**
 * The API path and query an `hittab:///api/...` URL names.
 * Only that form is accepted: no host (which keeps `hittab://<host>/` free for reaching another server later) and
 * nothing outside `/api/`.
 */
export function path(raw: string) {
  const parsed = URL.parse(raw)
  if (!parsed || !raw.startsWith("hittab:///") || !parsed.pathname.startsWith("/api/"))
    return Effect.fail(
      new TypeError(`Invalid hittab URI "${raw}": use hittab:///api/..., for example "hittab:///api/session".`),
    )
  return Effect.succeed(`${parsed.pathname}${parsed.search}`)
}
