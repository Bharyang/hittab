import { expect, test } from "bun:test"
import { TelegramUpdate } from "@hittab/core/telegram/update"

test("only a release that comes later is newer", () => {
  expect(TelegramUpdate.isNewer("1.0.19", "1.0.18")).toBe(true)
  expect(TelegramUpdate.isNewer("1.1.0", "1.0.99")).toBe(true)
  expect(TelegramUpdate.isNewer("2.0.0", "1.12.3")).toBe(true)
  expect(TelegramUpdate.isNewer("1.0.18", "1.0.18")).toBe(false)
  expect(TelegramUpdate.isNewer("1.0.9", "1.0.10")).toBe(false)
  // A build from source stays as it is.
  expect(TelegramUpdate.isNewer("1.0.19", "local")).toBe(false)
  expect(TelegramUpdate.isNewer("", "1.0.18")).toBe(false)
})
