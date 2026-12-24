import { Provider } from "../../provider.js"
import { hittab } from "../hittab.js"
export type Settings = Provider.SettingsOf<typeof hittab, "system-one">
export const model = Provider.entrypoint(hittab, { api: "system-one" })
