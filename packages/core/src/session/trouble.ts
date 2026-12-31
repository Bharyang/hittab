export * as SessionTrouble from "./trouble.js"

import type { SessionError } from "@hittab/schema/session-error"

// The names HitTab's own website gives the refusals it writes itself, in words for people.
const TOLD =
  /"(?:CreditsError|GoError|ModelError|MonthlyLimitError|RateLimitError|RequestError|TeamNotice|TrialEndedError|UserLimitError)"/

const PROVIDERS = "Check it in HitTab on your computer, under Settings › Providers."

const WORDS: Readonly<Record<string, string>> = {
  "provider.auth": `This AI needs a working key or sign-in. ${PROVIDERS}`,
  "provider.quota": "Your credit with this AI is used up. Top it up there, or use another AI.",
  "provider.rate-limit": "This AI is getting too many requests right now.",
  "provider.internal": "This AI has a problem on its side right now.",
  "provider.unknown": "This AI has a problem on its side right now.",
  "provider.content-filter": "This AI's safety rules stopped the answer. Try asking in another way.",
  "provider.invalid-request": "This AI didn't accept the request. Another one might.",
  "provider.unsupported-operation": "This AI didn't accept the request. Another one might.",
  "provider.no-route": `HitTab couldn't start this AI. ${PROVIDERS}`,
}

/**
 * Why the AI didn't answer, in everyday words, with its provider's own message in brackets where that tells more. The
 * desktop app says the same in the user's language: `packages/desktop/crates/hittab-kit/src/model/notice.rs` sorts the
 * cases there.
 */
export function words(error: SessionError.Error) {
  const said = error.message.replace(/\s+/g, " ").trim()
  if (TOLD.test(error.response?.body ?? "") || said.startsWith("This model isn't available right now.")) return said
  if (error.type === "provider.transport" || error.type === "provider.timeout") return connection(said)
  if (error.type === "provider.invalid-output") return "HitTab couldn't read this AI's answer."
  if (error.type === "provider.no-route" && said.startsWith("No model is available"))
    return "No AI is chosen yet. Choose one to go on."
  if (error.type === "provider.no-route" && said.startsWith("Model unavailable"))
    return "This AI isn't available any more. Choose another one."
  // Some providers answer an empty account as a wrong request or key.
  const empty = (error.type === "provider.auth" || error.type === "provider.invalid-request") && said.includes("credit")
  const plain = WORDS[empty ? "provider.quota" : error.type]
  if (!plain) return short(said, 500) || "Something went wrong."
  // A provider's raw data tells a person nothing.
  if (!said || said.includes("{")) return plain
  return `${plain} (${short(said, 200)})`
}

function short(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function connection(said: string) {
  if (said.includes("NODE_EXTRA_CA_CERTS"))
    return "Something on this computer or its network blocks the safe connection to the AI, such as a virus scanner."
  if (said.startsWith("Can't reach ")) return "Can't reach the AI. Check the computer's internet connection."
  if (said.includes("ECONNREFUSED"))
    return "This AI isn't answering. If it runs on your own computer, start it there first."
  return "The connection to the AI broke off."
}
