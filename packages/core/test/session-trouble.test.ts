import { describe, expect, test } from "bun:test"
import { SessionTrouble } from "@hittab/core/session/trouble"

const words = (type: string, message: string) => SessionTrouble.words({ type, message })

describe("SessionTrouble", () => {
  test("tells connection problems apart", () => {
    expect(words("provider.transport", "Can't reach api.test. Check the network connection. (getaddrinfo ENOTFOUND)")).toBe(
      "Can't reach the AI. Check the computer's internet connection.",
    )
    expect(words("provider.transport", "ECONNREFUSED: Unable to connect.")).toStartWith("This AI isn't answering.")
    expect(words("provider.transport", "unknown issuer\n\nSet the CA with NODE_EXTRA_CA_CERTS")).toContain("virus scanner")
    expect(words("provider.timeout", "No response")).toBe("The connection to the AI broke off.")
  })

  test("adds what the provider said, unless only a program can read it", () => {
    expect(words("provider.quota", "Insufficient\n Balance")).toEndWith("use another AI. (Insufficient Balance)")
    expect(words("provider.internal", '{"error":{"code":529}}')).toBe("This AI has a problem on its side right now.")
    expect(words("provider.internal", "x".repeat(500)).length).toBeLessThan(260)
  })

  test("finds an empty account behind a wrong request", () => {
    expect(words("provider.invalid-request", "Your credit balance is too low.")).toStartWith("Your credit with this AI")
  })

  test("keeps what is already said clearly", () => {
    const over = { type: "provider.quota", message: "Your free try is over. Sign in to keep going." }
    const body = JSON.stringify({ type: "error", error: { type: "TrialEndedError", message: over.message } })
    expect(SessionTrouble.words({ ...over, response: { body } })).toBe(over.message)
    expect(words("provider.internal", "This model isn't available right now. Try another.")).toStartWith("This model isn't")
    expect(words("output-limit", "The answer got too long.")).toBe("The answer got too long.")
    expect(words("unknown", " ")).toBe("Something went wrong.")
    expect(words("provider.no-route", "Model unavailable: a/b")).toBe("This AI isn't available any more. Choose another one.")
  })
})
