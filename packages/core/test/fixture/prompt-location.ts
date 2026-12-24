import type { FileSystem } from "@hittab/core/filesystem"
import { Bus } from "@hittab/core/bus"
import { Image } from "@hittab/core/image"
import { LocationServiceMap } from "@hittab/core/location-service-map"
import { makeLocationServiceMap } from "./location-service-map"
import type { LocationServices } from "@hittab/core/location-services"
import { Plugin } from "@hittab/core/plugin"
import { PluginHooks } from "@hittab/core/plugin/hooks"
import { Skill } from "@hittab/core/skill"
import type { Location } from "@hittab/schema/location"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import { LayerNode } from "@hittab/util/effect/layer-node"
import { Effect, Layer } from "effect"

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* makeLocationServiceMap(
        (_ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
      )
    }),
  ),
  deps: [Bus.node],
})
