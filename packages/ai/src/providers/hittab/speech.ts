import { Provider } from "../../provider.js"
import { hittab } from "../hittab.js"
export type Settings = Provider.SettingsOf<typeof hittab, "openai-speech">
export const model = Provider.entrypoint(hittab, { api: "openai-speech" })
