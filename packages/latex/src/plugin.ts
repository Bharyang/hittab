import { Plugin } from "@hittab/plugin/tui"
import { inlineLatexText } from "./inline"
import { createLatexCodeBlockRenderer } from "./markdown"

export default Plugin.define({
  id: "hittab.latex",
  setup(context) {
    const render = createLatexCodeBlockRenderer(context.renderer, () => ({
      text: context.theme.text.base,
      subdued: context.theme.text.muted,
    }))
    context.markdown.registerCodeBlockRenderer("latex", render)
    context.markdown.registerCodeBlockRenderer("math", render)
    context.markdown.registerInlineMathRenderer(inlineLatexText)
  },
})
