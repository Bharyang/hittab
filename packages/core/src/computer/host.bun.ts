export * as ComputerHost from "./host.bun.js"

import { dlopen } from "bun:ffi"
import { ComputerKeys } from "./keys.js"
import { ComputerPng } from "./png.js"
import type { Button, Computer, Point } from "./types.js"

// Screenshots shrink to fit this, which models read well and which keeps each one small.
const MAX = { width: 1280, height: 800 }

/** The Windows desktop, or undefined on other systems. */
export const open = (): Computer | undefined => (process.platform === "win32" ? (computer ??= connect()) : undefined)
let computer: Computer | undefined

function connect(): Computer {
  const user32 = dlopen("user32.dll", {
    SetThreadDpiAwarenessContext: { args: ["i64"], returns: "i64" },
    GetSystemMetrics: { args: ["i32"], returns: "i32" },
    GetDC: { args: ["ptr"], returns: "ptr" },
    ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
    SetCursorPos: { args: ["i32", "i32"], returns: "i32" },
    SendInput: { args: ["u32", "ptr", "i32"], returns: "u32" },
    GetForegroundWindow: { args: [], returns: "ptr" },
    GetWindowTextW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  }).symbols
  const gdi32 = dlopen("gdi32.dll", {
    CreateCompatibleDC: { args: ["ptr"], returns: "ptr" },
    CreateCompatibleBitmap: { args: ["ptr", "i32", "i32"], returns: "ptr" },
    SelectObject: { args: ["ptr", "ptr"], returns: "ptr" },
    SetStretchBltMode: { args: ["ptr", "i32"], returns: "i32" },
    StretchBlt: {
      args: ["ptr", "i32", "i32", "i32", "i32", "ptr", "i32", "i32", "i32", "i32", "u32"],
      returns: "i32",
    },
    GetDIBits: { args: ["ptr", "ptr", "u32", "u32", "ptr", "ptr", "u32"], returns: "i32" },
    DeleteObject: { args: ["ptr"], returns: "i32" },
    DeleteDC: { args: ["ptr"], returns: "i32" },
  }).symbols

  const size = () => {
    // Real pixels rather than the scaled ones Windows gives programs that don't ask. The setting belongs to the thread.
    user32.SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2)
    const screen = { width: user32.GetSystemMetrics(SM_CXSCREEN), height: user32.GetSystemMetrics(SM_CYSCREEN) }
    if (screen.width <= 0 || screen.height <= 0) throw new Error("This PC has no screen to use")
    const scale = Math.min(1, MAX.width / screen.width, MAX.height / screen.height)
    return {
      screen,
      width: Math.max(1, Math.round(screen.width * scale)),
      height: Math.max(1, Math.round(screen.height * scale)),
    }
  }

  const move = (point: Point) => {
    const at = size()
    if (point.x < 0 || point.y < 0 || point.x >= at.width || point.y >= at.height)
      throw new Error(`(${point.x}, ${point.y}) is outside the ${at.width}x${at.height} screenshot`)
    if (
      !user32.SetCursorPos(
        Math.round(((point.x + 0.5) * at.screen.width) / at.width - 0.5),
        Math.round(((point.y + 0.5) * at.screen.height) / at.height - 0.5),
      )
    )
      throw new Error(BLOCKED)
  }

  const send = (inputs: readonly Uint8Array[]) => {
    if (inputs.length === 0) return
    if (user32.SendInput(inputs.length, Buffer.concat(inputs), INPUT_SIZE) !== inputs.length) throw new Error(BLOCKED)
  }

  return {
    screenshot: () => {
      const { screen, width, height } = size()
      const pixels = new Uint8Array(width * height * 4)
      const display = user32.GetDC(null)
      const memory = gdi32.CreateCompatibleDC(display)
      const bitmap = gdi32.CreateCompatibleBitmap(display, width, height)
      try {
        const previous = gdi32.SelectObject(memory, bitmap)
        gdi32.SetStretchBltMode(memory, HALFTONE)
        const copied = gdi32.StretchBlt(
          memory,
          0,
          0,
          width,
          height,
          display,
          0,
          0,
          screen.width,
          screen.height,
          SRCCOPY,
        )
        gdi32.SelectObject(memory, previous)
        const info = Buffer.alloc(44)
        info.writeUInt32LE(40, 0)
        info.writeInt32LE(width, 4)
        // A negative height stores the top row first.
        info.writeInt32LE(-height, 8)
        info.writeUInt16LE(1, 12)
        info.writeUInt16LE(32, 14)
        if (!copied || gdi32.GetDIBits(memory, bitmap, 0, height, pixels, info, 0) !== height) throw new Error(BLOCKED)
      } finally {
        gdi32.DeleteObject(bitmap)
        gdi32.DeleteDC(memory)
        user32.ReleaseDC(null, display)
      }
      const title = new Uint16Array(256)
      const length = user32.GetWindowTextW(user32.GetForegroundWindow(), title, title.length)
      return {
        png: ComputerPng.encode(pixels, width, height),
        width,
        height,
        window: new TextDecoder("utf-16le").decode(title.subarray(0, length)),
      }
    },
    move,
    click: (point, button, count) => {
      move(point)
      send(Array.from({ length: count }, () => [mouse(press[button].down), mouse(press[button].up)]).flat())
    },
    drag: (from, to) => {
      move(from)
      send([mouse(press.left.down)])
      try {
        // Programs start a drag only once they see the pointer move with the button held.
        for (const step of [0.25, 0.5, 0.75, 1]) {
          move({ x: from.x + (to.x - from.x) * step, y: from.y + (to.y - from.y) * step })
          send([mouse(MOUSEEVENTF_MOVE)])
          Bun.sleepSync(20)
        }
      } finally {
        send([mouse(press.left.up)])
      }
    },
    scroll: (point, amount) => {
      move(point)
      send([
        ...(amount.down ? [mouse(MOUSEEVENTF_WHEEL, -amount.down * WHEEL_DELTA)] : []),
        ...(amount.right ? [mouse(MOUSEEVENTF_HWHEEL, amount.right * WHEEL_DELTA)] : []),
      ])
    },
    type: (text) =>
      send(
        // UTF-16 units, so characters outside the keyboard's layout and emoji arrive as written.
        Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).flatMap((unit) => {
          if (unit === 0x0d) return []
          if (unit === 0x0a) return [keyboard(ENTER, 0, 0), keyboard(ENTER, 0, KEYEVENTF_KEYUP)]
          return [keyboard(0, unit, KEYEVENTF_UNICODE), keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]
        }),
      ),
    key: (chord) => {
      const codes = ComputerKeys.parse(chord)
      const flags = (code: number) => (ComputerKeys.extended.has(code) ? KEYEVENTF_EXTENDEDKEY : 0)
      send([
        ...codes.map((code) => keyboard(code, 0, flags(code))),
        ...codes.toReversed().map((code) => keyboard(code, 0, flags(code) | KEYEVENTF_KEYUP)),
      ])
    },
  }
}

function mouse(flags: number, data = 0) {
  const input = Buffer.alloc(INPUT_SIZE)
  input.writeInt32LE(data, 16)
  input.writeUInt32LE(flags, 20)
  return input
}

function keyboard(key: number, unit: number, flags: number) {
  const input = Buffer.alloc(INPUT_SIZE)
  input.writeUInt32LE(INPUT_KEYBOARD, 0)
  input.writeUInt16LE(key, 8)
  input.writeUInt16LE(unit, 10)
  input.writeUInt32LE(flags, 12)
  return input
}

const BLOCKED =
  "Windows didn't allow it. The PC may be locked, or showing a prompt or a program that runs as administrator, which only the user can control."
const PER_MONITOR_AWARE_V2 = -4
const SM_CXSCREEN = 0
const SM_CYSCREEN = 1
const HALFTONE = 4
const SRCCOPY = 0xcc0020
// sizeof(INPUT) on 64-bit Windows, the only kind HitTab runs on.
const INPUT_SIZE = 40
const INPUT_KEYBOARD = 1
const KEYEVENTF_EXTENDEDKEY = 1
const KEYEVENTF_KEYUP = 2
const KEYEVENTF_UNICODE = 4
const MOUSEEVENTF_MOVE = 1
const MOUSEEVENTF_WHEEL = 0x800
const MOUSEEVENTF_HWHEEL = 0x1000
const WHEEL_DELTA = 120
const ENTER = 0x0d
const press: Record<Button, { readonly down: number; readonly up: number }> = {
  left: { down: 0x2, up: 0x4 },
  right: { down: 0x8, up: 0x10 },
  middle: { down: 0x20, up: 0x40 },
}
