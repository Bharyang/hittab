export * as GoalSpoken from "./spoken.js"

// "add this as a goal", "keep it as my goal", and the typos of a phone.
const AS_GOAL = /\b(?:add|set|make|keep|save|use|mark|take|put)(?:\s+[\w'’]+){0,3}?\s+as\s+(?:\w{1,3}\s+|your\s+|another\s+)?goals?\b/i
const IS_GOAL = /\b(?:make|set)\s+(?:this|that|it|these)\s+(?:a|the|my|your|our)\s+goal\b/i
const TO_GOAL = /\b(?:add|put|include)\s+(?:this|that|it|these|them)(?:\s+too)?\s+(?:to|in|into)\s+(?:the|my|your|our)?\s*goals?\b/i
// "add a goal to …", "new goal: …", "my goal is to …". The words after it are the goal, so all of it is kept.
const STARTS =
  /^\W*(?:(?:ok|okay|yes|please|also|and|now|then|can you|could you)[\s,]+)*(?:(?:add|set|create|start|make)\s+(?:a|another|new|the|this)\s+(?:new\s+)?goal\s*(?:to\b|for\b|of\b|:)|(?:my|the|our|new)\s+(?:new\s+)?goal\s*(?:is\b|:))/i
const NOT = /\b(?:don'?t|don’t|do not|never|without|instead of)\s+(?:\w+\s+){0,2}?(?:add|set|make|keep|save|use|mark|take|put|create|start)/i
const ASKS = /^\W*(?:how|what|why|when|where|who|which|does|did|do|is|are|should)\b/i
const FILLER = /^(?:ok|okay|yes|yeah|please|also|and|now|then|so|just|can you|could you|too|as well|thanks|[\s,.!?:;-])*$/i

/**
 * What someone wants as a goal when they say so in a message instead of using `/goal`. Empty when they point at
 * something said before, as in "add that as a goal". Undefined when the message sets no goal.
 */
export function objective(text: string) {
  if (NOT.test(text) || ASKS.test(text)) return undefined
  const said = [AS_GOAL, IS_GOAL, TO_GOAL].find((pattern) => pattern.test(text))
  if (!said) return STARTS.test(text) ? text.trim() : undefined
  const rest = text.replace(said, "").replace(/[ \t]{2,}/g, " ").trim()
  return FILLER.test(rest) ? "" : rest
}
