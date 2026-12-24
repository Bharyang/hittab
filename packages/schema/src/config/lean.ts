export * as ConfigLean from "./lean.js"

import { Schema } from "effect"

export const Level = Schema.Literals(["off", "lite", "full", "ultra"])
export type Level = typeof Level.Type
