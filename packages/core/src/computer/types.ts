export interface Point {
  readonly x: number
  readonly y: number
}

export type Button = "left" | "right" | "middle"

/** The screen, mouse and keyboard of the PC the server runs on. Points are in pixels of the last screenshot. */
export interface Computer {
  readonly screenshot: () => {
    readonly png: Uint8Array
    readonly width: number
    readonly height: number
    readonly window: string
  }
  readonly move: (point: Point) => void
  readonly click: (point: Point, button: Button, count: number) => void
  readonly drag: (from: Point, to: Point) => void
  /** Notches of the wheel: positive `down` scrolls down, positive `right` scrolls right. */
  readonly scroll: (point: Point, amount: { readonly down: number; readonly right: number }) => void
  readonly type: (text: string) => void
  /** A key or chord, such as `enter` or `ctrl+shift+s`. */
  readonly key: (chord: string) => void
}
