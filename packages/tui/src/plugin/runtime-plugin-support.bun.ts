import { ensurePluginRuntime, provides } from "@hittab/plugin/runtime"
import { Plugin, PluginContextProvider, usePlugin } from "@hittab/plugin/tui"
import { ensureRuntimePluginSupport } from "@opentui/solid/runtime-plugin-support/configure"

ensurePluginRuntime()
ensureRuntimePluginSupport({
  additional: {
    "@hittab/plugin/tui": { Plugin, PluginContextProvider, usePlugin },
  },
  preserve: provides,
})
