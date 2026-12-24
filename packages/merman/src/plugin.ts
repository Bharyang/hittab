import { Plugin } from "@hittab/plugin/tui"
import { createMermaidCodeBlockRenderer } from "./markdown.js"
import { resolveHitTabDiagramPalette } from "./palette.js"

export default Plugin.define({
  id: "hittab.merman",
  setup(context) {
    context.markdown.registerCodeBlockRenderer(
      "mermaid",
      createMermaidCodeBlockRenderer(context.renderer, () => ({
        colors: resolveHitTabDiagramPalette(context.theme, context.themeMode),
      })),
    )
  },
})
