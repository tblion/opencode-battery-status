import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Plugin } from "@opencode/plugin"
import { readBattery } from "../../src/platform"
import type { BatteryGuardRpc, ClientBatteryReport } from "../../src/rpc"
import plugin from "../../src/server"
import type { BatteryReading } from "../../src/shared/battery"

vi.mock("../../src/platform", () => ({ readBattery: vi.fn() }))

type PermissionHook = Parameters<Plugin.Context["permission"]["hook"]>[1]
type Evaluation = Parameters<PermissionHook>[0]

const sessionID = "ses_permission" as Evaluation["sessionID"]
const otherSessionID = "ses_other" as Evaluation["sessionID"]
const now = 1_798_000_000_000

function reading<const Source extends BatteryReading["source"]>(
  source: Source,
  powerSource: BatteryReading["powerSource"],
): BatteryReading & { source: Source } {
  return { source, powerSource, chargeStatus: "full", percent: 100, observedAt: now, detail: "untrusted detail" }
}

function evaluation(overrides: Partial<Evaluation> = {}): Evaluation {
  return {
    sessionID, action: "shell", resources: ["npm run build"], effect: "allow", message: "Native message",
    ...overrides,
  }
}

let cleanup: Awaited<ReturnType<typeof plugin.setup>>

async function setup(options: Plugin.Context["options"] = {}, serverPower: BatteryReading["powerSource"] = "ac") {
  vi.mocked(readBattery).mockResolvedValue(reading("server", serverPower))
  const dispose = vi.fn(async () => {})
  const hook = vi.fn(async (_name: "evaluate", _callback: PermissionHook) => ({ dispose }))
  const register = vi.fn(async (_definition: typeof BatteryGuardRpc, _handlers: {
    reportClient(input: ClientBatteryReport): Promise<unknown>
  }) => ({ events: { emit: async () => {} }, dispose: async () => {} }))
  const ctx = { options, rpc: { register }, session: { hook: async () => ({ dispose: async () => {} }) }, permission: { hook } }
  cleanup = await plugin.setup(ctx as unknown as Plugin.Context)
  expect(hook).toHaveBeenCalledExactlyOnceWith("evaluate", expect.any(Function))
  const [[, evaluate]] = hook.mock.calls
  const [[, handlers]] = register.mock.calls
  return { evaluate, reportClient: handlers.reportClient, dispose }
}

describe("server permission hook", () => {
  beforeEach(() => {
    cleanup = undefined
    vi.useFakeTimers({ now })
  })

  afterEach(async () => {
    await cleanup?.()
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it("converts a matching native allow into an ask, identifying the server on battery at 100%", async () => {
    const { evaluate, reportClient } = await setup({}, "battery")
    await reportClient({ sessionID, reading: reading("client", "ac") })
    const draft = evaluation({ resources: ["echo build", "NPM RUN BUILD"] })
    await evaluate(draft)
    expect(draft).toMatchObject({ effect: "ask", message: expect.stringMatching(/server.*battery.*100%/i) })
  })

  it.each([
    ["npm run build", "ask"],
    ["*npm run build*", "ask"],
    ["echo ready && npm run build", "allow"],
  ] as const)("applies %j to parsed segments independently (%s)", async (pattern, effect) => {
    const { evaluate } = await setup({ confirmation: "server", commandPatterns: [pattern] }, "battery")
    const draft = evaluation({ resources: ["echo ready", "npm run build"] })
    await evaluate(draft)
    expect(draft.effect).toBe(effect)
  })

  it.each([
    ["ask", "battery", "GET", "opencode:///api/session?limit=1", "/api/session?limit=1"],
    ["deny", "unknown", "POST", "opencode:///api/session#client", "/api/session"],
  ] as const)("leaves an internal OpenCode API fetch alone under unknownPolicy %s with a wildcard", async (
    unknownPolicy, powerSource, method, url, resourcePath,
  ) => {
    const { evaluate } = await setup({ confirmation: "server", commandPatterns: ["*"], unknownPolicy }, powerSource)
    for (const effect of ["allow", "ask"] as const) {
      const input = {
        resources: [`opencode api ${method.toLowerCase()} ${resourcePath}`],
        metadata: { method, url },
        source: { type: "tool", messageID: "msg_fetch", id: "call_fetch" },
        effect,
      } satisfies Partial<Evaluation>
      const draft = evaluation(input)
      await evaluate(draft)
      expect(draft).toEqual(evaluation(input))
    }
  })

  it.each([
    undefined,
    { reason: "Shell scanner could not analyze command" },
    { method: "GET", url: "https://example.test/api/session" },
    { method: "POST", url: "opencode:///api/session" },
    { method: "GET", url: "opencode:///api/other" },
  ])("does not mistake a real shell command for the API fetch when metadata is %j", async (metadata) => {
    const { evaluate } = await setup({ confirmation: "server", commandPatterns: ["*"] }, "battery")
    const draft = evaluation({ resources: ["opencode api get /api/session"], metadata })
    await evaluate(draft)
    expect(draft.effect).toBe("ask")
  })

  it("uses the hook sessionID instead of metadata and leaves an AC-only status alone", async () => {
    const { evaluate, reportClient } = await setup({ confirmation: "client" })
    await reportClient({ sessionID, reading: reading("client", "battery") })
    await reportClient({ sessionID: otherSessionID, reading: reading("client", "ac") })
    const onBattery = evaluation({ metadata: { sessionID: otherSessionID } })
    await evaluate(onBattery)
    expect(onBattery).toMatchObject({ effect: "ask", message: expect.stringMatching(/client.*battery/i) })
    expect(onBattery.message).not.toContain("untrusted detail")
    const onAc = evaluation({ sessionID: otherSessionID, metadata: { sessionID } })
    const before = { ...onAc }
    await evaluate(onAc)
    expect(onAc).toEqual(before)
  })

  it.each([
    { effect: "ask" },
    { effect: "deny" },
    { action: "external_directory" },
    { resources: ["npm run lint"], metadata: { command: "npm run build" } },
    { resources: [] },
  ] satisfies Partial<Evaluation>[])("keeps an existing decision or an out-of-scope input unchanged: %j", async (overrides) => {
    const { evaluate } = await setup({ confirmation: "server" }, "battery")
    const draft = evaluation(overrides)
    const before = { ...draft }
    await evaluate(draft)
    expect(draft).toEqual(before)
  })

  it("asks on a stale client only after the freshness cutoff, without exposing unsanitized detail", async () => {
    const { evaluate, reportClient } = await setup({ confirmation: "client", staleAfterSeconds: 1, unknownPolicy: "ask" })
    await reportClient({ sessionID, reading: reading("client", "ac") })
    await vi.advanceTimersByTimeAsync(1_000)
    const fresh = evaluation()
    await evaluate(fresh)
    expect(fresh).toEqual(evaluation())
    await vi.advanceTimersByTimeAsync(1)
    const stale = evaluation()
    await evaluate(stale)
    expect(stale).toMatchObject({ effect: "ask", message: expect.stringMatching(/client.*unknown/i) })
    expect(stale.message).not.toContain("untrusted detail")
  })

  it("leaves native allow and ask unchanged when an unknown source is explicitly allowed", async () => {
    const { evaluate } = await setup({ confirmation: "server", unknownPolicy: "allow" }, "unknown")
    for (const effect of ["allow", "ask"] as const) {
      const draft = evaluation({ effect })
      await evaluate(draft)
      expect(draft).toEqual(evaluation({ effect }))
    }
  })

  it("denies unknown sources explicitly without overriding a native deny", async () => {
    const { evaluate } = await setup({ unknownPolicy: "deny" }, "unknown")
    for (const effect of ["allow", "ask"] as const) {
      const draft = evaluation({ effect })
      await evaluate(draft)
      expect(draft).toMatchObject({ effect: "deny", message: expect.stringMatching(/client.*unknown.*server.*unknown/i) })
    }
    const nativeDeny = evaluation({ effect: "deny" })
    await evaluate(nativeDeny)
    expect(nativeDeny).toEqual(evaluation({ effect: "deny" }))
  })

  it("does not enforce the unknown policy when confirmation is off", async () => {
    const { evaluate } = await setup({ confirmation: "off", unknownPolicy: "deny" }, "unknown")
    const draft = evaluation()
    await evaluate(draft)
    expect(draft).toEqual(evaluation())
  })

  it("disposes the hook and no longer evaluates after unload", async () => {
    const { evaluate, dispose } = await setup({ confirmation: "server" }, "battery")
    await cleanup?.()
    expect(dispose).toHaveBeenCalledOnce()
    const draft = evaluation()
    await evaluate(draft)
    expect(draft).toEqual(evaluation())
  })
})
