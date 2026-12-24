#!/usr/bin/env bun
import path from "node:path"
import { pack } from "@hittab/script/pack"
import { syncGuiTypes } from "./sync-gui-types"

await syncGuiTypes()
await pack(path.resolve(import.meta.dir, ".."))
