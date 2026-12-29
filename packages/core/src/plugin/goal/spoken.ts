export * as GoalSpoken from "./spoken.js"

// "add this as a goal", "keep it as my goal", and the typos of a phone.
const AS_GOAL = /\b(?:add|set|make|keep|save|use|mark|take|put)(?:\s+[\w'’]+){0,3}?\s+as\s+(?:\w{1,3}\s+|your\s+|another\s+)?goals?\b/i
const IS_GOAL = /\b(?:make|set)\s+(?:this|that|it|these)\s+(?:a|the|my|your|our)\s+goal\b/i
const TO_GOAL = /\b(?:add|put|include)\s+(?:this|that|it|these|them)(?:\s+too)?\s+(?:to|in|into)\s+(?:the|my|your|our)?\s*goals?\b/i
// "add a goal to …", "new goal: …", "my goal is to …". The words after it are the goal.
const STARTS =
  /(?:^|\n)[ \t"'*>-]*(?:(?:ok|okay|yes|please|also|and|now|then|can you|could you)[\s,]+)*(?:(?:add|set|create|start|make)\s+(?:a|another|new|the|this)\s+(?:new\s+)?goal\s*(?:to\b|for\b|of\b|:)|(?:(?:add|set|create)\s+)?(?:my|the|our|new)\s+(?:new\s+)?goal\s*(?:is\b|:)|(?:add|set)\s+goal\s*:)[ \t]*/i
const NOT = /\b(?:don'?t|don’t|do not|never|without|instead of)\s+(?:\w+\s+){0,2}?(?:add|set|make|keep|save|use|mark|take|put|create|start)/i
const ASKS = /^\W*(?:how|what|why|when|where|who|which|does|did|do|is|are|should)(?:['’]?s)?\b/i
// "continue the remaining goals", "you forgot the previous goal", "get back to my goal".
const CONTINUES =
  /\b(?:continue|resume|finish|complete|keep\s+(?:working|going|improving)|(?:go|get|come)\s+back|return|forgot|forget|work\s+on)\b[^\n]{0,90}?\bgoals?\b/i
const NOT_CONTINUES = /\b(?:don'?t|don’t|do not|never|stop|pause|without|instead of|remove|delete|clear|cancel)\b/i
// What follows "add all this as a goal" and only makes sense with it: "and keep improving until it's final".
const LEANS = /^\W*(?:and|until|till|then|so|but|with|again)\b/i
const ALSO = /\b(?:also|too|as well)\b/i
const FILLER = /^(?:ok|okay|yes|yeah|please|also|and|now|then|so|just|can you|could you|too|as well|thanks|[\s,.!?:;-])*$/i

export interface Spoken {
  readonly words: string
  /** They point at something said before, as in "add that as a goal". */
  readonly earlier: boolean
  /** They say it belongs to the goal there already is, as in "add this to the goal". */
  readonly adds: boolean
}

// "add a goal" on a line of its own, which people write above or under what they want.
const ALONE = /(?:^|\n)[ \t]*(?:(?:ok|okay|yes|please|also|and|now|then)[\s,]+)*(?:add|set|create|start|make)\s+(?:(?:a|another|new|the|this|it|as)\s+){0,3}goals?[ \t]*[.!]*[ \t]*(?=\n|$)/gi

/** Only the work itself. A goal that still says "add a goal to …" is met by writing a goal down, and that is what an AI then does. */
export function work(text: string) {
  const rest = text
    .replace(STARTS, (match) => (match.startsWith("\n") ? "\n" : ""))
    .replace(ALONE, "")
    .trim()
    .replace(/^to\s+/i, "")
  if (!rest) return text.trim()
  return /^\w+:\/\//.test(rest) ? rest : rest.charAt(0).toUpperCase() + rest.slice(1)
}

/** What someone wants as a goal when they say so in a message instead of using `/goal`. Undefined when it sets none. */
export function objective(text: string): Spoken | undefined {
  if (NOT.test(text) || ASKS.test(text)) return undefined
  const said = [AS_GOAL, IS_GOAL, TO_GOAL].find((pattern) => pattern.test(text))
  if (!said) return STARTS.test(text) ? { words: work(text), earlier: false, adds: ALSO.test(text) } : undefined
  const adds = said === TO_GOAL || ALSO.test(text)
  const rest = text.replace(said, "").replace(/[ \t]{2,}/g, " ").trim()
  if (FILLER.test(rest)) return { words: "", earlier: true, adds }
  return { words: rest, earlier: LEANS.test(rest) && rest.split(/\s+/).length <= 15, adds }
}

/** They ask to carry on with a goal they set, or believe they set, before. */
export const continues = (text: string) => !ASKS.test(text) && !NOT_CONTINUES.test(text) && CONTINUES.test(text)
