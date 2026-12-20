import type { BatteryReading } from "./battery"
import type { BatteryGuardConfig } from "./config"

type Source = BatteryReading["source"]
type Status = Record<Source, BatteryReading>
type PolicyDecision = { effect: "ask" | "deny"; reasons: string[] }

function matchesGlob(command: string[], pattern: string[]): boolean {
  let index = 0
  let token = 0
  let star = -1
  let retry = 0

  while (index < command.length) {
    if (pattern[token] === "*") {
      star = token++
      retry = index
    } else if (pattern[token] === "?" || pattern[token] === command[index]) {
      token++
      index++
    } else if (star !== -1) {
      // Seul le dernier joker a besoin d’absorber un caractère de plus.
      token = star + 1
      index = ++retry
    } else {
      return false
    }
  }
  while (pattern[token] === "*") token++
  return token === pattern.length
}

/** Compare un motif glob à une seule ressource de commande complète. */
export function matchesCommand(commandResource: string, patterns: readonly string[]): boolean {
  const characters = Array.from(commandResource, (character) => character.toLowerCase())
  return patterns.some((pattern) => matchesGlob(characters, Array.from(pattern, (character) => character.toLowerCase())))
}

/** Les segments fournis par OpenCode sont comparés séparément, sans reconstruire la ligne brute. */
export function matchesCommandResources(resources: readonly string[], patterns: readonly string[]): boolean {
  return resources.some((resource) => matchesCommand(resource, patterns))
}

export function evaluateBatteryPolicy(status: Status, config: BatteryGuardConfig): PolicyDecision | undefined {
  const { confirmation, thresholdPercent, unknownPolicy } = config
  if (confirmation === "off") return

  const sources: Source[] = confirmation === "client" || confirmation === "server"
    ? [confirmation]
    : ["client", "server"]
  const unknown: string[] = []
  const battery: string[] = []
  // L’état serveur normalise déjà toute observation absente ou périmée en « unknown ».
  for (const source of sources) {
    const { powerSource, percent } = status[source]
    if (powerSource === "ac") continue
    if (powerSource === "unknown" || percent === null) {
      unknown.push(`${source} battery status is unknown`)
    } else if (percent <= thresholdPercent) {
      battery.push(`${source} is on battery (${percent}%)`)
    }
  }

  // « both » exige deux batteries pour le seuil ; la règle d’inconnu s’applique à chaque source requise.
  if (unknown.length && unknownPolicy === "deny") return { effect: "deny", reasons: unknown }
  const reasons = confirmation === "both" && battery.length !== sources.length ? [] : [...battery]
  if (unknownPolicy === "ask") reasons.push(...unknown)
  if (reasons.length) return { effect: "ask", reasons }
}

export function requiresConfirmation(commandResource: string, status: Status, config: BatteryGuardConfig): boolean {
  return matchesCommand(commandResource, config.commandPatterns) && evaluateBatteryPolicy(status, config)?.effect === "ask"
}
