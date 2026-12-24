import { Provider } from "../../provider.js"
import { hittab } from "../hittab.js"
export type Settings = Provider.SettingsOf<typeof hittab, "openai-transcription">
export const model = Provider.entrypoint(hittab, { api: "openai-transcription" })
