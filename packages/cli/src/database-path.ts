import path from "node:path"
import { HITTAB_CHANNEL } from "./version"

export function databasePath(data: string) {
  const filename =
    process.env.HITTAB_DB ??
    (["latest", "dev", "beta", "next", "prod"].includes(HITTAB_CHANNEL) ||
    process.env.HITTAB_DISABLE_CHANNEL_DB === "1" ||
    process.env.HITTAB_DISABLE_CHANNEL_DB === "true"
      ? "hittab.db"
      : `hittab-${HITTAB_CHANNEL.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`)
  return filename === ":memory:" ? filename : path.resolve(data, filename)
}
