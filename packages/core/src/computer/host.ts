export * as ComputerHost from "./host.js"

import type { Computer } from "./types.js"

/** Without `bun:ffi` (the Node build) nothing can reach the screen. */
export const open = (): Computer | undefined => undefined
