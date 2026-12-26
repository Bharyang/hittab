export * as Secret from "./secret.js"

import { Context, Effect, Layer, Schema } from "effect"
import { makeGlobalNode } from "@hittab/util/effect/app-node"
import type { Secret } from "@hittab/schema/secret"
import { KV } from "./kv.js"
import type { Location } from "./location.js"

const PREFIX = "secret:"
/** Windows keeps at most 2,560 bytes in one entry. */
const MOST_BYTES = 2_500
/** Anything shorter would also hide ordinary words and numbers in what the AI reads. */
const LEAST_CHARACTERS = 6
/** They decide which programs a command starts, so a secret must never take their place. */
const RESERVED =
  /^(path|pathext|comspec|systemroot|windir|home|userprofile|shell|node_options|bash_env|env|ld_.*|dyld_.*|hittab_.*)$/i

export class SecretError extends Schema.TaggedError<SecretError>()("Secret.Error", { message: Schema.String }) {}

/** Where the values are kept: the computer's own password store. */
export interface VaultInterface {
  readonly get: (name: string) => Effect.Effect<string | undefined, SecretError>
  readonly set: (name: string, value: string) => Effect.Effect<void, SecretError>
  readonly remove: (name: string) => Effect.Effect<void, SecretError>
}
export class Vault extends Context.Service<Vault, VaultInterface>()("@hittab/SecretVault") {}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    // The cause could quote the value.
    catch: () => new SecretError({ message: "This computer's password store didn't answer." }),
  })

export const vaultNode = makeGlobalNode({
  service: Vault,
  layer: Layer.succeed(
    Vault,
    Vault.of({
      get: (name) =>
        attempt(async () => {
          return (await Bun.secrets.get({ service: "hittab", name })) ?? undefined
        }),
      set: (name, value) => attempt(async () => Bun.secrets.set({ service: "hittab", name, value })),
      remove: (name) =>
        attempt(async () => {
          await Bun.secrets.delete({ service: "hittab", name })
        }),
    }),
  ),
  deps: [],
})

export interface Interface {
  readonly list: (place: string) => Effect.Effect<Secret.List>
  readonly set: (place: string, name: string, value: string) => Effect.Effect<void, SecretError>
  readonly remove: (place: string, name: string) => Effect.Effect<void, SecretError>
  /** What commands in this place get as environment variables. */
  readonly environment: (place: string) => Effect.Effect<Readonly<Record<string, string>>>
  /** Replaces every secret in the text of `value`, however deep, with its name. */
  readonly hide: <A>(value: A) => Effect.Effect<A>
}
export class Service extends Context.Service<Service, Interface>()("@hittab/Secret") {}

/** Secrets belong to a project. Folders without one keep their own, or they would all share. */
export const placeOf = (location: Location.Interface) =>
  location.vcs ? `project:${location.project.id}` : `folder:${location.directory}`

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const kv = yield* KV.Service
    const vault = yield* Vault
    // Place, then name, then value. A value the store wouldn't give back has none, and is still listed.
    const places = new Map<string, Map<string, string | undefined>>()
    const patterns: { hidden: ReadonlyArray<readonly [string, string]> } = { hidden: [] }
    let kept: Secret.List["kept"] = "vault"
    const at = (place: string) => {
      const found = places.get(place) ?? new Map<string, string | undefined>()
      places.set(place, found)
      return found
    }
    const refresh = () => {
      patterns.hidden = Array.from(places.values())
        .flatMap((secrets) => Array.from(secrets))
        .flatMap(([name, value]) => (value === undefined ? [] : forms(value).map((form) => [form, name] as const)))
        // A secret inside a longer one must not break it up first.
        .toSorted((a, b) => b[0].length - a[0].length)
    }
    const key = (place: string, name: string) => `${place}/${name}`
    const load = yield* Effect.cached(
      Effect.gen(function* () {
        for (const entry of yield* KV.scanAll(kv, PREFIX)) {
          const place = entry.key.slice(PREFIX.length)
          const names = Array.isArray(entry.value)
            ? entry.value.filter((name): name is string => typeof name === "string")
            : []
          for (const name of names)
            at(place).set(name, yield* vault.get(key(place, name)).pipe(Effect.orElseSucceed(() => undefined)))
        }
        refresh()
      }),
    )
    const names = (place: string) => Array.from(at(place).keys()).toSorted()

    return Service.of({
      list: Effect.fn("Secret.list")(function* (place) {
        yield* load
        return { names: names(place), kept }
      }),
      set: Effect.fn("Secret.set")(function* (place, name, value) {
        yield* load
        if (RESERVED.test(name))
          return yield* new SecretError({ message: `${name} is used by the computer itself. Choose another name.` })
        if (value.trim().length < LEAST_CHARACTERS)
          return yield* new SecretError({ message: `A secret needs at least ${LEAST_CHARACTERS} characters.` })
        if (Buffer.byteLength(value) > MOST_BYTES)
          return yield* new SecretError({
            message: `That is too long. A secret can have up to ${MOST_BYTES} characters.`,
          })
        if (value.includes("\0"))
          return yield* new SecretError({ message: "That secret has a character commands can't use." })
        const saved = yield* vault.set(key(place, name), value).pipe(
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("no password store; keeping a secret in memory only").pipe(Effect.as(false)),
          ),
        )
        at(place).set(name, value)
        refresh()
        // Only what the store has is remembered for the next start.
        if (saved) yield* kv.set(PREFIX + place, names(place))
        kept = saved ? "vault" : "memory"
      }),
      remove: Effect.fn("Secret.remove")(function* (place, name) {
        yield* load
        if (!at(place).has(name)) return
        // The name stays listed when the store still has the value, so it can be tried again.
        if (kept === "vault") yield* vault.remove(key(place, name))
        at(place).delete(name)
        refresh()
        yield* kv.set(PREFIX + place, names(place))
      }),
      environment: Effect.fn("Secret.environment")(function* (place) {
        yield* load
        return Object.fromEntries(
          Array.from(at(place)).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const])),
        )
      }),
      hide: <A>(value: A) =>
        load.pipe(Effect.map(() => (patterns.hidden.length === 0 ? value : conceal(value, patterns.hidden)))),
    })
  }),
)

/** How a value shows up in what programs print: as it is, in an address, in JSON, and in base64. */
function forms(value: string) {
  const text = value.trim()
  return Array.from(
    new Set([
      text,
      text.replaceAll("\r\n", "\n"),
      encodeURIComponent(text),
      JSON.stringify(text).slice(1, -1),
      Buffer.from(text).toString("base64").replace(/=+$/, ""),
      Buffer.from(value).toString("base64").replace(/=+$/, ""),
    ]),
  ).filter((form) => form.length >= LEAST_CHARACTERS)
}

function conceal<A>(value: A, hidden: ReadonlyArray<readonly [string, string]>): A
function conceal(value: unknown, hidden: ReadonlyArray<readonly [string, string]>): unknown {
  if (typeof value === "string")
    return hidden.reduce(
      (text, [form, name]) => (text.includes(form) ? text.replaceAll(form, () => `[secret ${name}]`) : text),
      value,
    )
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value
  if (Array.isArray(value)) {
    const next = value.map((item) => conceal(item, hidden))
    return next.some((item, index) => item !== value[index]) ? next : value
  }
  // A changed thought no longer matches its signature, and the AI company would refuse it.
  if ("type" in value && value.type === "reasoning") return value
  const changed = Object.entries(value).flatMap(([field, item]) => {
    const next = conceal(item, hidden)
    return next === item ? [] : [[field, next] as const]
  })
  if (changed.length === 0) return value
  return Object.assign(Object.create(Object.getPrototypeOf(value)), value, Object.fromEntries(changed))
}

export const node = makeGlobalNode({ service: Service, layer, deps: [KV.node, vaultNode] })
