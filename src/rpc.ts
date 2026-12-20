import { Rpc } from "@opencode/plugin/rpc"
import type { BatteryReading } from "./shared/battery.js"

export interface BatterySessionInput {
  sessionID: string
}

export interface ClientBatteryReport extends BatterySessionInput {
  reading: BatteryReading & { source: "client" }
}

export interface BatteryStatus {
  client: BatteryReading & { source: "client" }
  server: BatteryReading & { source: "server" }
}

export type BatteryStatusEvent = Record<string, never>

const sessionID = { type: "string", minLength: 1 } as const

function readingSchema(source: BatteryReading["source"]) {
  return {
    type: "object",
    properties: {
      source: { const: source },
      powerSource: { enum: ["battery", "ac", "unknown"] },
      chargeStatus: { enum: ["charging", "discharging", "full", "unknown"] },
      percent: { anyOf: [{ type: "number", minimum: 0, maximum: 100 }, { type: "null" }] },
      observedAt: { type: "number", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      detail: { type: "string" },
    },
    required: ["source", "powerSource", "chargeStatus", "percent", "observedAt"],
    additionalProperties: false,
  } as const
}

const readings = { client: readingSchema("client"), server: readingSchema("server") }

export const BatteryGuardRpc = Rpc.define({
  id: "battery-guard",
  methods: {
    reportClient: {
      input: {
        type: "object",
        properties: { sessionID, reading: readings.client },
        required: ["sessionID", "reading"],
        additionalProperties: false,
      },
      output: { type: "object", properties: {}, additionalProperties: false },
    },
    getStatus: {
      input: {
        type: "object",
        properties: { sessionID },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: readings,
        required: ["client", "server"],
        additionalProperties: false,
      },
    },
  },
  events: {
    status: {
      schema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
})
