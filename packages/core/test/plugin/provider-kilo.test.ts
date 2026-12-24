import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Plugin } from "@hittab/core/plugin"
import { PluginHost } from "@hittab/core/plugin/host"
import { ProviderPlugins } from "@hittab/core/plugin/provider"
import { KiloPlugin } from "@hittab/core/plugin/provider/attribution"
import { Provider } from "@hittab/core/provider"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const addPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* KiloPlugin.effect(host)
})

describe("KiloPlugin", () => {
  test("is registered so legacy referer headers can be applied", () => {
    expect(ProviderPlugins.map((item) => item.id)).toContain("hittab.provider.kilo")
  })

  it.effect("applies legacy referer headers only to Kilo endpoints", () =>
    Effect.gen(function* () {
      const catalog = yield* Provider.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.make("kilo"), (provider) => {
          provider.package = "@hittab/ai/providers/openai-compatible"
          provider.settings = { baseURL: "https://api.kilo.ai/api/gateway" }
          provider.headers = { Existing: "value" }
        })
        catalog.update(Provider.ID.openrouter, () => {})
      })
      yield* addPlugin()
      expect((yield* catalog.get(Provider.ID.make("kilo")))?.headers).toEqual({
        Existing: "value",
        "HTTP-Referer": "https://hittab.com/",
        "X-Title": "hittab",
      })
      expect((yield* catalog.get(Provider.ID.openrouter))?.headers).toBeUndefined()
    }),
  )

  it.effect("uses endpoint package matching instead of a provider ID guard", () =>
    Effect.gen(function* () {
      const catalog = yield* Provider.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.make("kilo"), (provider) => {
          provider.package = Provider.aisdk("kilo")
        })
        catalog.update(Provider.ID.make("custom-kilo"), (provider) => {
          provider.package = "@hittab/ai/providers/openai-compatible"
          provider.settings = { baseURL: "https://api.kilo.ai/api/gateway" }
        })
      })
      yield* addPlugin()

      expect((yield* catalog.get(Provider.ID.make("kilo")))?.headers).toBeUndefined()
      expect((yield* catalog.get(Provider.ID.make("custom-kilo")))?.headers).toEqual({
        "HTTP-Referer": "https://hittab.com/",
        "X-Title": "hittab",
      })
    }),
  )
})
