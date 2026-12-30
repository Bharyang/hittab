// service-ready.mjs <service.json> <old process id> <seconds>: waits until a new background service answers, and fails
// when that took longer than the given time.
import { readFile } from "node:fs/promises"

const [file, old, limit] = process.argv.slice(2)
const began = Date.now()

async function ready() {
  const service = JSON.parse(await readFile(file, "utf8"))
  if (String(service.pid) === old) return false
  const answer = await fetch(`${service.url}/api/info`, {
    headers: { authorization: `Basic ${Buffer.from(`hittab:${service.password}`).toString("base64")}` },
    signal: AbortSignal.timeout(2000),
  })
  return answer.ok
}

while (!(await ready().catch(() => false))) await new Promise((next) => setTimeout(next, 500))
const seconds = Math.round((Date.now() - began) / 1000)
console.log(`a new service answers after ${seconds} s`)
process.exit(seconds <= Number(limit) ? 0 : 1)
