export * as AgentConnection from "./connection.js"

import { isRecord } from "@hittab/util/record"
import { launch } from "@hittab/util/launch"

/** Answers what an agent asks, such as leave to run a command. Undefined says it can't be asked for that. */
export type Answer = (method: string, params: unknown) => Promise<unknown> | undefined

/** The agent answered a request with an error. */
export class AgentError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Command {
  readonly file: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
}

export interface Interface {
  readonly request: (method: string, params: object) => Promise<unknown>
  readonly notify: (method: string, params: object) => void
  readonly closed: () => boolean
  readonly close: () => void
}

/** A message longer than this isn't one, and would only fill memory. */
const LONGEST_LINE = 32 * 1024 * 1024
const STDERR_KEPT = 2_000

/** Starts an agent and talks to it in JSON-RPC, one message a line. */
export function open(
  command: Command,
  on: { readonly update: (params: unknown) => void; readonly answer: Answer },
): Interface {
  const child = launch(command.file, [...command.args], {
    cwd: command.cwd,
    env: { ...process.env, ...command.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  const waiting = new Map<number, PromiseWithResolvers<unknown>>()
  let next = 1
  let ended: Error | undefined
  let stderr = ""
  let buffer = ""

  const end = (error: Error) => {
    if (ended) return
    ended = error
    waiting.forEach((call) => call.reject(error))
    waiting.clear()
  }
  const send = (message: object) => {
    if (!ended) child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  }
  const receive = (line: string) => {
    const message = parse(line)
    // Some agents print a greeting before they speak the protocol.
    if (!message) return
    const id = message.id
    if (typeof message.method === "string") {
      if (id === undefined || id === null) {
        if (message.method === "session/update") on.update(message.params)
        return
      }
      const answer = on.answer(message.method, message.params)
      if (!answer) return send({ id, error: { code: -32601, message: "Method not found" } })
      void answer.then(
        (result) => send({ id, result }),
        () => send({ id, error: { code: -32603, message: "HitTab couldn't answer" } }),
      )
      return
    }
    const call = typeof id === "number" ? waiting.get(id) : undefined
    if (!call || typeof id !== "number") return
    waiting.delete(id)
    if (!isRecord(message.error)) return call.resolve(message.result)
    call.reject(
      new AgentError(
        typeof message.error.code === "number" ? message.error.code : 0,
        typeof message.error.message === "string" ? message.error.message : "The agent refused.",
      ),
    )
  }

  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""
    lines.filter((line) => line.trim() !== "").forEach(receive)
    if (buffer.length > LONGEST_LINE) stop(new Error("The agent sent something that isn't a message."))
  })
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_KEPT)
  })
  // A write after the agent exited fails here; its exit says more.
  child.stdin?.on("error", () => {})
  child.on("error", (error) => end(new Error(`It couldn't start: ${error.message}`)))
  child.on("close", (code) =>
    end(
      new Error(
        `It stopped${code === null ? "" : ` with code ${code}`}. ${stderr.trim().split("\n").at(-1)?.slice(0, 300) ?? ""}`.trim(),
      ),
    ),
  )

  function stop(error: Error) {
    end(error)
    child.stdin?.end()
    kill(child.pid)
    child.kill()
  }

  return {
    request(method, params) {
      if (ended) return Promise.reject(ended)
      const id = next++
      const call = Promise.withResolvers<unknown>()
      waiting.set(id, call)
      send({ id, method, params })
      return call.promise
    },
    notify: (method, params) => send({ method, params }),
    closed: () => ended !== undefined,
    close: () => stop(new Error("It was stopped.")),
  }
}

/** On Windows an agent installed with npm runs behind a command prompt, and ending that alone would leave it running. */
function kill(pid: number | undefined) {
  if (process.platform !== "win32" || pid === undefined) return
  launch("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }).on("error", () => {})
}

function parse(line: string) {
  if (!line.trimStart().startsWith("{")) return undefined
  try {
    const value: unknown = JSON.parse(line)
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}
