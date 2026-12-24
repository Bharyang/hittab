export const available = true

export async function resolveBinary() {
  return process.env.HITTAB_PTY_BIN || "hittab-pty"
}
