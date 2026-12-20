import { JsonSchema, Schema, SchemaRepresentation } from "effect"
import { describe, expect, it } from "vitest"
import { BatteryGuardRpc } from "../../src/rpc.js"
import { parseConfig } from "../../src/shared/config.js"

describe("Battery Guard configuration", () => {
  it("uses the documented defaults when options are absent", () => {
    expect(parseConfig()).toEqual({
      refreshSeconds: 60,
      thresholdPercent: 100,
      commandPatterns: [
        "*npm run build*", "*pnpm run build*", "*pnpm build*", "*yarn build*",
        "*cargo build*", "*cargo check*", "*dotnet build*", "*dotnet publish*",
        "make*", "* make*", "gmake*", "* gmake*",
      ],
      confirmation: "either",
      unknownPolicy: "ask",
      staleAfterSeconds: 180,
    })
  })

  it("merges partial overrides and allows every field to be configured", () => {
    expect(parseConfig({ refreshSeconds: 30 })).toEqual({ ...parseConfig(), refreshSeconds: 30 })

    const options = {
      refreshSeconds: 10,
      thresholdPercent: 0,
      commandPatterns: ["*compile*"],
      confirmation: "both",
      unknownPolicy: "deny",
      staleAfterSeconds: 25,
    }
    expect(parseConfig(options)).toEqual(options)
    expect(parseConfig({ commandPatterns: [] }).commandPatterns).toEqual([])
  })

  it("keeps the default and supplied pattern lists independent of parsed options", () => {
    parseConfig().commandPatterns.length = 0
    expect(parseConfig().commandPatterns).toContain("*cargo build*")
    const commandPatterns = ["*compile*"]
    parseConfig({ commandPatterns }).commandPatterns.push("*test*")
    expect(commandPatterns).toEqual(["*compile*"])
  })

  it.each<[string, unknown]>([
    ["null options", null],
    ["array options", []],
    ["an unknown option", { refreshSecond: 60 }],
    ["a zero refresh interval", { refreshSeconds: 0 }],
    ["a fractional refresh interval", { refreshSeconds: 0.5 }],
    ["a negative staleness interval", { staleAfterSeconds: -1 }],
    ["a string staleness interval", { staleAfterSeconds: "180" }],
    ["a non-finite refresh interval", { refreshSeconds: Infinity }],
    ["a refresh interval that overflows the timer", { refreshSeconds: 2_147_484 }],
    ["a negative threshold", { thresholdPercent: -1 }],
    ["a threshold above 100", { thresholdPercent: 101 }],
    ["a NaN threshold", { thresholdPercent: NaN }],
    ["a string instead of patterns", { commandPatterns: "*build*" }],
    ["a non-string pattern", { commandPatterns: ["*build*", 12] }],
    ["a blank pattern", { commandPatterns: [" "] }],
    ["an unknown confirmation policy", { confirmation: "all" }],
    ["an unknown unknown-state policy", { unknownPolicy: "ignore" }],
  ])("rejects %s", (_description, options) => {
    expect(() => parseConfig(options)).toThrow(TypeError)
  })
})

// Même conversion JSON Schema → codec Effect que dans le cœur d’OpenCode 2.6.4.
function decode(schema: JsonSchema.JsonSchema) {
  const document = JsonSchema.fromSchemaDraft2020_12(schema)
  const { ast } = SchemaRepresentation.fromJsonSchemaDocument(document)
  return Schema.decodeUnknownSync(Schema.make<Schema.Codec<unknown>>(ast))
}

describe("Battery Guard RPC", () => {
  const sessionID = "ses_test"
  const client = {
    source: "client",
    powerSource: "battery",
    chargeStatus: "full",
    percent: 100,
    observedAt: 1_767_000_000_000,
  }
  const server = {
    source: "server",
    powerSource: "unknown",
    chargeStatus: "unknown",
    percent: null,
    observedAt: 0,
    detail: "No battery reading",
  }

  it("exposes the methods and event under the battery-guard ID", () => {
    expect(BatteryGuardRpc.id).toBe("battery-guard")
    expect(Object.keys(BatteryGuardRpc.methods).sort()).toEqual(["getStatus", "reportClient"])
    expect(Object.keys(BatteryGuardRpc.events)).toEqual(["status"])
  })

  it.each([0, 62.5, 100, null])("accepts percentage %s", (percent) => {
    const input = { sessionID, reading: { ...client, percent } }
    expect(decode(BatteryGuardRpc.methods.reportClient.input)(input)).toEqual(input)
  })

  it.each<[string, Record<string, unknown>]>([
    ["a negative percentage", { percent: -1 }],
    ["a percentage above 100", { percent: 100.1 }],
    ["a string percentage", { percent: "100" }],
    ["a boolean percentage", { percent: true }],
    ["a NaN percentage", { percent: NaN }],
    ["an infinite percentage", { percent: Infinity }],
    ["a missing percentage", { percent: undefined }],
    ["an invalid power source", { powerSource: "mains" }],
    ["an invalid charge status", { chargeStatus: "unplugged" }],
    ["a spoofed server source", { source: "server" }],
    ["a malformed timestamp", { observedAt: "now" }],
    ["a malformed detail", { detail: 42 }],
  ])("rejects a client reading with %s", (_description, overrides) => {
    const parse = decode(BatteryGuardRpc.methods.reportClient.input)
    expect(() => parse({ sessionID, reading: { ...client, ...overrides } })).toThrow()
  })

  it("validates the session lookup and the acknowledgement", () => {
    const parseInput = decode(BatteryGuardRpc.methods.getStatus.input)
    const parseOutput = decode(BatteryGuardRpc.methods.reportClient.output)
    expect(parseInput({ sessionID })).toEqual({ sessionID })
    expect(() => parseInput({})).toThrow()
    expect(() => parseInput({ sessionID: "" })).toThrow()
    expect(parseOutput({})).toEqual({})
    expect(() => parseOutput(undefined)).toThrow()
  })

  it("validates labelled readings in explicit responses and forbids them in broadcast events", () => {
    const parseOutput = decode(BatteryGuardRpc.methods.getStatus.output)
    const parseEvent = decode(BatteryGuardRpc.events.status.schema)
    expect(parseOutput({ client, server })).toEqual({ client, server })
    expect(parseEvent({})).toEqual({})
    expect(() => parseOutput({ client, server: { ...server, percent: 101 } })).toThrow()
    expect(() => parseOutput({ client, server: client })).toThrow()
    expect(() => parseEvent({ sessionID })).toThrow()
    expect(() => parseEvent({ sessionID, client, server })).toThrow()
  })
})
