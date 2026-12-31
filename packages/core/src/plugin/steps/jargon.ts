/**
 * Words and names only people who write code know. Other languages borrow most of them, so this works beyond English.
 * Words that also have an everyday meaning, such as "branch" or "route", are left out.
 */
const INSIDER = [
  /\b(?:end-?points?|payloads?|middlewares?|web-?hooks?|callbacks?|controllers?|schemas?|runtimes?|back-?ends?|front-?ends?)\b/gi,
  /\b(?:migrat(?:e|ed|es|ing|ions?)|quer(?:y|ies|ied)|cach(?:e|es|ed|ing)|(?:re-?)?deploy(?:s|ed|ing|ments?)?|refactor(?:s|ed|ing)?)\b/gi,
  /\b(?:commit(?:s|ted|ting)?|rebas(?:e|ed|ing)|pull requests?|merge conflicts?|repos?|repositor(?:y|ies)|regressions?)\b/gi,
  /\b(?:compil(?:e|es|ed|ing|ation)|lint(?:s|ed|er|ing)?|type-?check(?:s|ed|ing)?|unit tests?|e2e|test suites?|assertions?|fixtures?)\b/gi,
  /\b(?:pars(?:e|es|ed|er|ing)|seriali[sz](?:e|es|ed|ing|ation)|idempoten(?:t|cy)|back-?off|async|boolean|null|regex|syntax)\b/gi,
  /\b(?:std(?:err|out)|exit codes?|stack traces?|race conditions?|dependenc(?:y|ies)|environment variables?|localhost|scaffold(?:s|ed|ing)?)\b/gi,
  /\b(?:mock(?:s|ed)?(?!-?up)|stub(?:s|bed)?|hash(?:es|ed|ing)?|server-side|client-side|embeddings?|configs?|fall-?backs?|re-?runs?)\b/gi,
  /\b(?:deploy|build|release|production) (?:jobs?|locks?|runs?|logs?|pipelines?|artifacts?|builds?|deploy(?:s|ments?)?|databases?)\b/gi,
  /\b(?:gateway|integration|smoke|end-to-end) tests?\b/gi,
  /\b(?:enforc(?:es|ed|ing|ement)|validat(?:e|es|ed|ing|ions?)|persisted|parity|modals?|timeouts?|workflows?|out-of-memory|scop(?:ed|ing))\b/gi,
  /\b(?:tool|permission|access|token|role|data)[- ]scopes?\b|\bend[- ]to[- ]end\b(?!-? ?encrypt)|\bvector (?:similarity|search|stores?)\b/gi,
  /\b(?!(?:high|low|entry|sea|eye|ground|street|top|mid|next|senior|junior|beginner|expert)-)[a-z]+-level\b/gi,
  /\b(?:view-?ports?|breakpoints?|overflow(?:s|ed|ing)?|responsive (?:layouts?|designs?|issues?)|preview servers?)\b/gi,
  /\b(?:(?:main|header|app|vendor|css|js) (?:bundles?|chunks?)|(?:feature|cancellation|status) flags?|saved?(?:,| and) push(?:ed)?)\b/gi,
  /\blatest main\b(?! (?:menu|page|screen|picture|image|photo|title|heading|course)s?\b)|\b(?:run|code|execution|call|fallback) paths?\b/gi,
  /\b(?:concurrent (?:changes?|push(?:es)?|work|fix(?:es)?|runs?)|wir(?:e[sd]?|ing) (?:up|into|through))\b/gi,
  // People do know API keys: they paste them into the settings.
  /\bAPIs?\b(?! keys?\b)(?: (?:routes?|calls?|layers?|responses?|requests?)\b)?/g,
  /\b(?:JSON|SQL|CLI|SDK|ORM|CRUD|RPC|DOM|HTTP(?: \d{3})?|CI|MCP|QA)\b/g,
  // Results of checks and numbers of runs: "12 tests", "deploy #31", "a 401 response".
  /\b\d+ (?:unit |integration )?(?:tests|specs)\b/gi,
  /\b(?:build|run|job|deploy|deployment|workflow|issue|ticket|PR) \**#\d+/gi,
  /\b[45]\d\d (?:errors?|responses?|status)\b/gi,
  // Names from the code: files, functions and what is written in one word.
  /[\w./-]*\w\.(?:[cm]?[jt]sx?|php|py|rb|go|rs|java|kt|swift|cs|cpp|vue|svelte|s?css|sql|sh|ps1|ya?ml|toml|json|lock|env)\b/gi,
  /\b\w+\(\)|\b[a-z]+(?:_[a-z\d]+)+\b|\b(?!i[A-Z]|e[A-Z]|mac)[a-z]{2,}[A-Z]\w+\b/g,
]

/** "Tool-scope" is the same as "tool scope". */
const alike = (word: string) => word.toLowerCase().replaceAll("-", " ")

/** What somebody who has never written code can't follow in a message, as it is written there. */
export const jargon = (text: string) => {
  // A command or text to copy, and an address, are there to be used.
  const said = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/\bhttps?:\/\/\S+/g, " ")
  const found = INSIDER.flatMap((kind) => Array.from(said.matchAll(kind)))
    .toSorted((a, b) => a.index - b.index)
    .map((match) => match[0].replaceAll("*", ""))
  return found.filter((word, at) => found.findIndex((other) => alike(other) === alike(word)) === at)
}
