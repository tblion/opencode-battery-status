const confirmations = ["either", "client", "server", "both", "off"] as const
const unknownPolicies = ["ask", "allow", "deny"] as const

export interface BatteryGuardConfig {
  refreshSeconds: number
  thresholdPercent: number
  commandPatterns: string[]
  confirmation: (typeof confirmations)[number]
  unknownPolicy: (typeof unknownPolicies)[number]
  staleAfterSeconds: number
}

const defaults: BatteryGuardConfig = {
  refreshSeconds: 60,
  thresholdPercent: 100,
  commandPatterns: [
    "*npm run build*",
    "*pnpm run build*",
    "*pnpm build*",
    "*yarn build*",
    "*cargo build*",
    "*cargo check*",
    "*dotnet build*",
    "*dotnet publish*",
    "make*",
    "* make*",
    "gmake*",
    "* gmake*",
  ],
  confirmation: "either",
  unknownPolicy: "ask",
  staleAfterSeconds: 180,
}

// Au-delà de cette durée, un timer JavaScript risque de retomber à 1 ms.
const maxRefreshSeconds = Math.floor(2_147_483_647 / 1000)

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isChoice<T extends string>(choices: readonly T[], value: unknown): value is T {
  return choices.some((choice) => choice === value)
}

export function parseConfig(options: unknown = {}): BatteryGuardConfig {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError("Battery Guard options must be an object")
  }
  const prototype = Object.getPrototypeOf(options)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Battery Guard options must be a plain object")
  }
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(defaults, key)) throw new TypeError(`Unknown Battery Guard option: ${key}`)
  }

  const merged: Record<keyof BatteryGuardConfig, unknown> = { ...defaults, ...options }
  const { refreshSeconds, thresholdPercent, commandPatterns, confirmation, unknownPolicy, staleAfterSeconds } = merged

  if (!isPositiveInteger(refreshSeconds) || refreshSeconds > maxRefreshSeconds) {
    throw new TypeError(`refreshSeconds must be an integer from 1 to ${maxRefreshSeconds}`)
  }
  if (
    typeof thresholdPercent !== "number" ||
    !Number.isFinite(thresholdPercent) ||
    thresholdPercent < 0 ||
    thresholdPercent > 100
  ) {
    throw new TypeError("thresholdPercent must be a number from 0 to 100")
  }
  if (!isPositiveInteger(staleAfterSeconds)) {
    throw new TypeError("staleAfterSeconds must be a positive safe integer")
  }
  if (!isChoice(confirmations, confirmation)) {
    throw new TypeError(`confirmation must be one of: ${confirmations.join(", ")}`)
  }
  if (!isChoice(unknownPolicies, unknownPolicy)) {
    throw new TypeError(`unknownPolicy must be one of: ${unknownPolicies.join(", ")}`)
  }
  if (!Array.isArray(commandPatterns)) {
    throw new TypeError("commandPatterns must be an array of non-blank strings")
  }
  const patterns: unknown[] = [...commandPatterns]
  if (!patterns.every((pattern): pattern is string => typeof pattern === "string" && pattern.trim().length > 0)) {
    throw new TypeError("commandPatterns must be an array of non-blank strings")
  }

  return {
    refreshSeconds,
    thresholdPercent,
    commandPatterns: patterns,
    confirmation,
    unknownPolicy,
    staleAfterSeconds,
  }
}
