import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.HITTAB_PASSWORD
  const previousLegacyPassword = process.env.HITTAB_SERVER_PASSWORD
  const previousValue = process.env.HITTAB_SESSION_ENV_TEST
  process.env.HITTAB_PASSWORD = "password"
  process.env.HITTAB_SERVER_PASSWORD = "legacy"
  process.env.HITTAB_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.HITTAB_PASSWORD
  else process.env.HITTAB_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.HITTAB_SERVER_PASSWORD
  else process.env.HITTAB_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.HITTAB_SESSION_ENV_TEST
  else process.env.HITTAB_SESSION_ENV_TEST = previousValue

  expect(environment.HITTAB_PASSWORD).toBeUndefined()
  expect(environment.HITTAB_SERVER_PASSWORD).toBeUndefined()
  expect(environment.HITTAB_SESSION_ENV_TEST).toBe("included")
})
