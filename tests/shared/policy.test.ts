import { describe, expect, it } from "vitest"
import type { BatteryReading } from "../../src/shared/battery"
import { parseConfig } from "../../src/shared/config"
import { matchesCommand, matchesCommandResources, requiresConfirmation } from "../../src/shared/policy"

const command = "npm run build"
const battery = { powerSource: "battery", chargeStatus: "full", percent: 40 } as const
const ac = { powerSource: "ac", chargeStatus: "discharging", percent: null } as const
const unknown = { powerSource: "unknown", chargeStatus: "full", percent: 100 } as const

function status(client: Omit<BatteryReading, "source" | "observedAt">, server = client) {
  return {
    client: { ...client, source: "client", observedAt: 1 },
    server: { ...server, source: "server", observedAt: 1 },
  } satisfies Record<string, BatteryReading>
}

describe("matchesCommand", () => {
  it.each([
    ["NPM RUN BUILD", ["npm run build"], true],
    ["prefix NPM\nRUN BUILD suffix", ["*npm?run build*"], true],
    ["npm run build", ["*cargo*", "npm*build"], true],
    ["build🛠", ["build?"], true],
    ["build[dev]+.sh", ["build[dev]+.sh"], true],
    ["npm run build", ["build"], false],
    ["npm run build\n", ["npm run build"], false],
    ["npmrun build", ["npm?run build"], false],
    ["npm  run build", ["npm?run build"], false],
    ["buildd+.sh", ["build[dev]+.sh"], false],
    ["npm run build", [], false],
  ] as const)("matches %j against %j → %s", (text, patterns, expected) => {
    expect(matchesCommand(text, [...patterns])).toBe(expected)
  })
})

describe("matchesCommandResources", () => {
  const resources = ["echo ready", "npm run build"]

  it("matches a complete parsed segment, but never reconstructs the original composite line", () => {
    expect(matchesCommandResources(resources, ["npm run build"])).toBe(true)
    expect(matchesCommandResources(resources, ["*npm run build*"])).toBe(true)
    expect(matchesCommandResources(resources, ["echo ready && npm run build"])).toBe(false)
    expect(matchesCommandResources(resources, ["echo*npm run build"])).toBe(false)
  })
})

describe("requiresConfirmation", () => {
  it("uses an inclusive threshold and never confuses battery charge with supply", () => {
    const config = parseConfig({ thresholdPercent: 40 })
    expect(requiresConfirmation(command, status(battery, ac), config)).toBe(true)
    expect(requiresConfirmation(command, status({ ...battery, percent: 41 }, ac), config)).toBe(false)
    expect(requiresConfirmation(command, status(ac), config)).toBe(false)
    expect(requiresConfirmation(command, status({ ...battery, percent: 100 }, ac), parseConfig())).toBe(true)
    expect(requiresConfirmation("npm run lint", status(battery), config)).toBe(false)
  })

  it.each([
    ["either", true, true, true],
    ["client", true, false, true],
    ["server", false, true, true],
    ["both", false, false, true],
    ["off", false, false, false],
  ] as const)("honors the %s selector", (confirmation, clientOnly, serverOnly, both) => {
    const config = parseConfig({ confirmation })
    expect(requiresConfirmation(command, status(battery, ac), config)).toBe(clientOnly)
    expect(requiresConfirmation(command, status(ac, battery), config)).toBe(serverOnly)
    expect(requiresConfirmation(command, status(battery), config)).toBe(both)
  })

  it.each([
    ["ask", true],
    ["allow", false],
    ["deny", false],
  ] as const)("treats unknown input with %s (a denial is not a request for confirmation)", (unknownPolicy, asks) => {
    const config = parseConfig({ unknownPolicy })
    expect(requiresConfirmation(command, status(unknown, ac), config)).toBe(asks)
    expect(requiresConfirmation(command, status(ac, { ...battery, percent: null }), config)).toBe(asks)
    expect(requiresConfirmation(command, status(battery, unknown), config)).toBe(unknownPolicy !== "deny")
    expect(requiresConfirmation(command, status(ac, unknown), { ...config, confirmation: "client" })).toBe(false)
    expect(requiresConfirmation(command, status(unknown, ac), { ...config, confirmation: "both" })).toBe(asks)
    expect(requiresConfirmation(command, status(unknown), { ...config, confirmation: "off" })).toBe(false)
  })
})
