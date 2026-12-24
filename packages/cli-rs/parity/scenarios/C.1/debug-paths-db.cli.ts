// `debug paths db` with a relative `HITTAB_DB`, which resolves against the data directory.
import { defineCli } from "../../cli/run"

export default defineCli({
  args: ["debug", "paths", "db"],
  env: { HITTAB_DB: "../custom/./my.db" },
})
