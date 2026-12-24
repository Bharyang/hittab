import { expect, test } from "bun:test"
import { selectTheme, selectThemeMode, supportsThemeMode, themeModes } from "@hittab/theme/tui"
import { getHitTabClassicTheme } from "../../../src/theme"

test("selects complete light and dark themes independently", () => {
  const light = selectTheme(getHitTabClassicTheme(), "light")
  const dark = selectTheme(getHitTabClassicTheme(), "dark")
  expect(selectTheme(getHitTabClassicTheme())).toEqual(light)
  expect(light.hue).toEqual(getHitTabClassicTheme().light.hue)
  expect(dark.text).toEqual(getHitTabClassicTheme().base.text)
  expect(dark.hue).toEqual(getHitTabClassicTheme().dark.hue)
  expect(selectThemeMode(getHitTabClassicTheme(), "dark")).toEqual({ theme: dark, mode: "dark" })
})

test("selects the available mode when the requested mode is missing", () => {
  const lightOnly = { base: getHitTabClassicTheme().base, light: getHitTabClassicTheme().light } as const
  const darkOnly = { base: getHitTabClassicTheme().base, dark: getHitTabClassicTheme().dark } as const

  expect(themeModes(lightOnly)).toEqual(["light"])
  expect(themeModes(darkOnly)).toEqual(["dark"])
  expect(supportsThemeMode(lightOnly, "light")).toBeTrue()
  expect(supportsThemeMode(lightOnly, "dark")).toBeFalse()
  expect(selectThemeMode(lightOnly, "dark")).toEqual({ theme: selectTheme(getHitTabClassicTheme(), "light"), mode: "light" })
  expect(selectThemeMode(darkOnly, "light")).toEqual({ theme: selectTheme(getHitTabClassicTheme(), "dark"), mode: "dark" })
})
