export * as ComputerKeys from "./keys.js"

/** Windows virtual key codes by the names people and models write. */
const named: Record<string, number> = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  capslock: 0x14,
  escape: 0x1b,
  esc: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  printscreen: 0x2c,
  insert: 0x2d,
  delete: 0x2e,
  del: 0x2e,
  win: 0x5b,
  windows: 0x5b,
  super: 0x5b,
  meta: 0x5b,
  menu: 0x5d,
  ";": 0xba,
  "=": 0xbb,
  ",": 0xbc,
  "-": 0xbd,
  ".": 0xbe,
  "/": 0xbf,
  "`": 0xc0,
  "[": 0xdb,
  "\\": 0xdc,
  "]": 0xdd,
  "'": 0xde,
}

/** Keys that need the extended flag, or Windows reads them as the number pad's. */
export const extended: ReadonlySet<number> = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2c, 0x2d, 0x2e, 0x5b, 0x5d,
])

/** The key codes of a chord such as `ctrl+shift+s`, in the order to press them. */
export function parse(chord: string) {
  return chord
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .map((name) => {
      if (/^[a-z0-9]$/.test(name)) return name.toUpperCase().charCodeAt(0)
      const fn = /^f([1-9]|1\d|2[0-4])$/.exec(name)
      if (fn) return 0x6f + Number(fn[1])
      const code = named[name.replace(/^arrow|[\s_-](?=.)/g, "")]
      if (code === undefined) throw new Error(`Unknown key "${name}" in "${chord}"`)
      return code
    })
}
