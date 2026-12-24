// The environment of the D.1 scenarios: `hittab-native` delegates to the TS CLI from source (`bin/hittab`),
// so both sides run the same TypeScript and must print the same thing. The TS side ignores these variables.
import path from "node:path"

const cli = path.resolve(import.meta.dir, "../../../../cli")

export const env = {
  HITTAB_TS_BIN: path.join(import.meta.dir, "bin/hittab"),
  D1_CLI: cli,
  D1_PRELOAD: Bun.resolveSync("@opentui/solid/preload", cli),
}
