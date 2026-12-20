import { afterEach, describe, expect, it, vi } from "vitest"
import type { Plugin } from "@opencode/plugin"
import { readBattery } from "../../src/platform"
import { BatteryGuardRpc, type BatterySessionInput, type ClientBatteryReport } from "../../src/rpc"
import { parseConfig } from "../../src/shared/config"
import type { BatteryReading } from "../../src/shared/battery"
import plugin from "../../src/server"
import { createBatteryState } from "../../src/server/state"

vi.mock("../../src/platform", () => ({ readBattery: vi.fn() }))

const start = 1_798_000_000_000

function reading<const Source extends BatteryReading["source"]>(
  source: Source,
  overrides: Partial<Omit<BatteryReading, "source">> = {},
): BatteryReading & { source: Source } {
  return {
    powerSource: "battery", chargeStatus: "discharging", percent: 45, observedAt: start, ...overrides, source,
  }
}

function unknown(source: BatteryReading["source"], observedAt = 0) {
  return { source, powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt } satisfies BatteryReading
}

function setupState() {
  let now = start
  const state = createBatteryState(parseConfig({ staleAfterSeconds: 10 }), () => now)
  return { state, advance: (ms: number) => { now += ms } }
}

describe("battery state", () => {
  it("reports both sources as unknown before the first observations", async () => {
    const { state } = setupState()
    expect(await state.combinedStatus("local")).toMatchObject({
      client: unknown("client"), server: unknown("server"),
    })
  })

  it("returns the single observed host without inventing a client reading", async () => {
    const { state } = setupState()
    const server = reading("server", { percent: 100, chargeStatus: "full" })
    state.updateServer(server)
    expect(await state.combinedStatus("local")).toMatchObject({ client: unknown("client"), server })
  })

  it("keeps the two source-labelled readings distinct without inferring topology", async () => {
    const { state } = setupState()
    const client = reading("client")
    const server = reading("server", { powerSource: "ac", chargeStatus: "charging", percent: 81 })
    state.reportClient({ sessionID: "one", reading: client })
    state.updateServer(server)
    expect(await state.combinedStatus("one")).toEqual({ client, server })
  })

  it("expires only the client past the cutoff, without refreshing the expired timestamp", async () => {
    const { state, advance } = setupState()
    const client = reading("client")
    state.reportClient({ sessionID: "one", reading: client })
    advance(10_000)
    const server = reading("server", { observedAt: start + 10_000 })
    state.updateServer(server)
    expect(await state.combinedStatus("one")).toEqual({ client, server })
    advance(1)
    state.reportClient({ sessionID: "one", reading: client })
    expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client", start), server })
  })

  it("expires a stale server even when the probe returns the same cached sample again", async () => {
    const { state, advance } = setupState()
    const server = reading("server")
    state.updateServer(server)
    advance(10_001)
    state.updateServer(server)
    const client = reading("client", { observedAt: start + 10_001 })
    state.reportClient({ sessionID: "one", reading: client })
    expect(await state.combinedStatus("one")).toMatchObject({ client, server: unknown("server", start) })
  })

  it("preserves explicit unknown observations and never assumes that full means AC", async () => {
    const { state } = setupState()
    const client = reading("client", { powerSource: "unknown", chargeStatus: "full", percent: 100 })
    const server = reading("server", { ...unknown("server"), detail: "No usable battery observation" })
    state.reportClient({ sessionID: "one", reading: client })
    state.updateServer(server)
    expect(await state.combinedStatus("one")).toEqual({ client, server })
  })

  it("does not present future, out-of-range or undated data as fresh", async () => {
    const { state } = setupState()
    state.reportClient({ sessionID: "one", reading: reading("client", { observedAt: start + 60_001 }) })
    state.reportClient({ sessionID: "two", reading: reading("client", { observedAt: 0 }) })
    state.updateServer(reading("server", { percent: 101 }))
    expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client"), server: unknown("server") })
    expect(await state.combinedStatus("two")).toMatchObject({ client: unknown("client") })
  })

  it("isolates sessions and does not replace a newer client observation with an older one", async () => {
    const { state, advance } = setupState()
    const first = reading("client", { percent: 27 })
    const second = reading("client", { percent: 91, powerSource: "ac" })
    const server = reading("server")
    state.updateServer(server)
    state.reportClient({ sessionID: "one", reading: first })
    state.reportClient({ sessionID: "two", reading: second })
    advance(1)
    const newer = reading("client", { observedAt: start + 1, percent: 26 })
    state.reportClient({ sessionID: "one", reading: newer })
    state.reportClient({ sessionID: "one", reading: first })
    expect(await state.combinedStatus("one")).toEqual({ client: newer, server })
    expect(await state.combinedStatus("two")).toEqual({ client: second, server })
    expect(await state.combinedStatus("three")).toMatchObject({ client: unknown("client"), server })
  })

  it("accepts a realistic clock lead without prolonging freshness on replay", async () => {
    const { state, advance } = setupState()
    const client = reading("client", { observedAt: start + 30_000 })
    state.reportClient({ sessionID: "one", reading: client })
    expect(await state.combinedStatus("one")).toMatchObject({ client })
    advance(9_000)
    state.reportClient({ sessionID: "one", reading: client })
    advance(1_001)
    expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client", client.observedAt) })
  })

  it.each([
    ["invalid", reading("client", { percent: 101, observedAt: start + 2 })],
    ["unobserved", reading("client", { ...unknown("client") })],
  ])("keeps the ordering watermark after a report that is %s", async (_name, invalid) => {
    const { state, advance } = setupState()
    advance(2)
    state.reportClient({ sessionID: "one", reading: reading("client", { observedAt: start + 1 }) })
    state.reportClient({ sessionID: "one", reading: invalid })
    for (const observedAt of [start, start + 1]) {
      state.reportClient({ sessionID: "one", reading: reading("client", { observedAt }) })
      expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client") })
    }
    const newer = reading("client", { observedAt: start + 2 })
    state.reportClient({ sessionID: "one", reading: newer })
    expect(await state.combinedStatus("one")).toMatchObject({ client: newer })
  })

  it.each([
    ["dated unknown", reading("client", { ...unknown("client", start) })],
    ["dated invalid", reading("client", { observedAt: start, percent: 101 })],
  ])("ignores a delayed %s instead of replacing a fresh observation", async (_name, delayed) => {
    const { state, advance } = setupState()
    const older = reading("client", { percent: 17 })
    const client = reading("client", { observedAt: start + 1, percent: 92 })
    advance(2)
    state.reportClient({ sessionID: "one", reading: client })
    state.reportClient({ sessionID: "one", reading: delayed })
    expect(await state.combinedStatus("one")).toMatchObject({ client })
    state.reportClient({ sessionID: "one", reading: older })
    expect(await state.combinedStatus("one")).toMatchObject({ client })
  })

  it("degrades on an undated report without treating its arrival as an acquisition time", async () => {
    const { state, advance } = setupState()
    const client = reading("client", { observedAt: start + 1 })
    advance(5)
    state.reportClient({ sessionID: "one", reading: client })
    state.reportClient({ sessionID: "one", reading: reading("client", unknown("client")) })
    expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client") })
    state.reportClient({ sessionID: "one", reading: client })
    expect(await state.combinedStatus("one")).toMatchObject({ client: unknown("client") })
    const notAsNewAsReceipt = reading("client", { observedAt: start + 2 })
    state.reportClient({ sessionID: "one", reading: notAsNewAsReceipt })
    expect(await state.combinedStatus("one")).toMatchObject({ client: notAsNewAsReceipt })
  })
})

type TestDraft = { sessionID: string; system: { type: "text"; text: string }[] }
async function setupPlugin(
  options = { refreshSeconds: 2, staleAfterSeconds: 3 },
  emit = vi.fn(async (_event: string, _data: Record<string, unknown>) => {}),
) {
  const disposeRpc = vi.fn(async () => {})
  const disposeHook = vi.fn(async () => {})
  const register = vi.fn(async (_definition: typeof BatteryGuardRpc, _handlers: {
    reportClient(input: ClientBatteryReport): Promise<unknown>
    getStatus(input: BatterySessionInput): Promise<unknown>
  }) => ({ events: { emit }, dispose: disposeRpc }))
  const hook = vi.fn(async (_name: string, _callback: (draft: TestDraft) => Promise<void>) => ({
    dispose: disposeHook,
  }))
  const ctx = {
    options, rpc: { register }, session: { hook },
    permission: { hook: async () => ({ dispose: async () => {} }) },
  }
  const cleanup = await plugin.setup(ctx as unknown as Plugin.Context)
  const [[definition, handlers]] = register.mock.calls
  function getHook(name: string) {
    const callback = hook.mock.calls.find(([registered]) => name === registered)?.[1]
    if (!callback) throw new Error(`Missing session hook: ${name}`)
    return callback
  }
  return { cleanup, definition, handlers, hook, getHook, emit, disposeRpc, disposeHook }
}

function deferredReading() {
  let resolve!: (reading: BatteryReading) => void
  const promise = new Promise<BatteryReading>((done) => { resolve = done })
  return { promise, resolve }
}

describe("server plugin lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it("relays per-session reports only through explicit RPC calls, without a session event", async () => {
    vi.useFakeTimers({ now: start })
    vi.mocked(readBattery).mockImplementation(async () => reading("server", { observedAt: Date.now() }))
    const { cleanup, definition, handlers, getHook, emit } = await setupPlugin()
    try {
      expect(plugin.id).toBe("battery-guard")
      expect(definition).toBe(BatteryGuardRpc)
      const client = reading("client", { percent: 77, detail: "untrusted client text" })
      const other = reading("client", { percent: 19 })
      const server = reading("server")
      expect(await handlers.reportClient({ sessionID: "one", reading: client })).toEqual({})
      expect(await handlers.reportClient({ sessionID: "two", reading: other })).toEqual({})
      expect(await handlers.getStatus({ sessionID: "one" })).toEqual({ client, server })
      expect(await handlers.getStatus({ sessionID: "two" })).toEqual({ client: other, server })
      expect(await handlers.getStatus({ sessionID: "three" })).toMatchObject({ client: unknown("client"), server })
      expect(emit.mock.calls).toEqual([["status", {}]])
      const draft: TestDraft = { sessionID: "one", system: [] }
      await getHook("context")(draft)
      expect(draft.system[0]?.text).toContain("client: power=battery, charge=discharging, level=77%")
      expect(draft.system[0]?.text).not.toContain("untrusted client text")
      await vi.advanceTimersByTimeAsync(4_000)
      expect(emit.mock.calls).toEqual([["status", {}], ["status", {}], ["status", {}]])
      expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({ client: unknown("client") })
    } finally {
      await cleanup?.()
    }
  })

  it("injects and refreshes the status in context, generate and compaction, but not title", async () => {
    vi.useFakeTimers({ now: start })
    vi.mocked(readBattery).mockImplementation(async () => reading("server", { observedAt: Date.now() }))
    const { cleanup, hook, getHook, disposeRpc, disposeHook } = await setupPlugin()
    try {
      const names = ["context", "generate", "compaction"]
      expect(hook.mock.calls.map(([name]) => name).sort()).toEqual([...names].sort())
      await vi.advanceTimersByTimeAsync(0)
      for (const name of names) {
        const draft: TestDraft = { sessionID: "one", system: [{ type: "text", text: "Existing instructions" }] }
        await getHook(name)(draft)
        await getHook(name)(draft)
        expect(draft.system).toHaveLength(2)
        expect(draft.system[0]?.text).toBe("Existing instructions")
        expect(draft.system[1]?.text).toContain("client: power=unknown")
        expect(draft.system[1]?.text).toContain("server: power=battery, charge=discharging, level=45%")
        expect(draft.system[1]?.text).toContain(`observedAt=${start} (Unix ms)`)
      }
    } finally {
      await cleanup?.()
    }
    expect(disposeRpc).toHaveBeenCalledOnce()
    expect(disposeHook).toHaveBeenCalledTimes(3)
  })

  it("continues emitting empty ticks beyond the freshness window without a renewed RPC call", async () => {
    vi.useFakeTimers({ now: start })
    vi.mocked(readBattery).mockImplementation(async () => reading("server", { observedAt: Date.now() }))
    const emit = vi.fn(async (_event: string, _data: Record<string, unknown>) => {})
      .mockImplementationOnce(() => new Promise(() => {}))
    const { cleanup, handlers } = await setupPlugin(undefined, emit)
    try {
      await handlers.getStatus({ sessionID: "one" })
      await vi.advanceTimersByTimeAsync(8_000)
      expect(readBattery).toHaveBeenCalledTimes(5)
      expect(emit.mock.calls).toEqual(Array.from({ length: 5 }, () => ["status", {}]))
    } finally {
      await cleanup?.()
    }
    await vi.advanceTimersByTimeAsync(4_000)
    expect(emit).toHaveBeenCalledTimes(5)
  })

  it("signals the first observation only once it is available to an early RPC reader", async () => {
    vi.useFakeTimers({ now: start })
    const startup = deferredReading()
    vi.mocked(readBattery).mockReturnValueOnce(startup.promise)
    const { cleanup, handlers, emit } = await setupPlugin()
    try {
      expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
      expect(emit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(500)
      const server = reading("server", { observedAt: Date.now() })
      let atSignal: unknown
      emit.mockImplementation(async () => { atSignal = await handlers.getStatus({ sessionID: "one" }) })
      startup.resolve(server)
      await vi.advanceTimersByTimeAsync(0)
      expect(emit.mock.calls).toEqual([["status", {}]])
      expect(atSignal).toMatchObject({ server })
      expect(readBattery).toHaveBeenCalledOnce()
    } finally {
      startup.resolve(reading("server"))
      await cleanup?.()
    }
  })

  it("shares each physical reading between two setups whose 2-second ticks overlap the probe", async () => {
    vi.useFakeTimers({ now: start })
    const startup = deferredReading()
    const refresh = deferredReading()
    vi.mocked(readBattery).mockReturnValueOnce(startup.promise).mockReturnValueOnce(refresh.promise)
    const first = await setupPlugin()
    let second: Awaited<ReturnType<typeof setupPlugin>> | undefined
    try {
      await vi.advanceTimersByTimeAsync(100)
      second = await setupPlugin()
      expect(readBattery).toHaveBeenCalledOnce()
      expect(await second.handlers.getStatus({ sessionID: "two" })).toMatchObject({ server: unknown("server") })
      await vi.advanceTimersByTimeAsync(300)
      const initial = reading("server", { observedAt: Date.now() })
      startup.resolve(initial)
      await vi.advanceTimersByTimeAsync(0)
      expect(await first.handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: initial })
      expect(await second.handlers.getStatus({ sessionID: "two" })).toMatchObject({ server: initial })

      await vi.advanceTimersByTimeAsync(1_700)
      expect(readBattery).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(300)
      const updated = reading("server", { observedAt: Date.now(), percent: 62 })
      refresh.resolve(updated)
      await vi.advanceTimersByTimeAsync(0)
      for (const [setup, sessionID] of [[first, "one"], [second, "two"]] as const) {
        expect(await setup.handlers.getStatus({ sessionID })).toMatchObject({ server: updated })
        expect(setup.emit.mock.calls).toEqual([["status", {}], ["status", {}]])
      }
      expect(readBattery).toHaveBeenCalledTimes(2)
    } finally {
      await first.cleanup?.()
      await second?.cleanup?.()
      startup.resolve(reading("server"))
      refresh.resolve(reading("server"))
      await vi.advanceTimersByTimeAsync(0)
    }
  })

  it("does not notify the unloaded owner but still refreshes the other setup waiting for its probe", async () => {
    vi.useFakeTimers({ now: start })
    const startup = deferredReading()
    vi.mocked(readBattery).mockReturnValueOnce(startup.promise)
    const first = await setupPlugin()
    let second: Awaited<ReturnType<typeof setupPlugin>> | undefined
    try {
      await vi.advanceTimersByTimeAsync(100)
      second = await setupPlugin()
      await first.cleanup?.()
      first.emit.mockClear()
      second.emit.mockClear()
      const server = reading("server", { observedAt: Date.now() })
      startup.resolve(server)
      await vi.advanceTimersByTimeAsync(0)
      expect(first.emit).not.toHaveBeenCalled()
      expect(await first.handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
      expect(second.emit.mock.calls).toEqual([["status", {}]])
      expect(await second.handlers.getStatus({ sessionID: "two" })).toMatchObject({ server })
      expect(readBattery).toHaveBeenCalledOnce()
    } finally {
      await first.cleanup?.()
      await second?.cleanup?.()
      startup.resolve(reading("server"))
      await vi.advanceTimersByTimeAsync(0)
    }
  })

  it("expires each setup's wait independently without rejoining the same timed-out probe", async () => {
    vi.useFakeTimers({ now: start })
    const startup = deferredReading()
    vi.mocked(readBattery).mockReturnValueOnce(startup.promise)
    const first = await setupPlugin()
    let second: Awaited<ReturnType<typeof setupPlugin>> | undefined
    try {
      await vi.advanceTimersByTimeAsync(9_500)
      second = await setupPlugin()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await first.handlers.getStatus({ sessionID: "one" })).toMatchObject({
        server: { ...unknown("server"), detail: "Battery probe timed out" },
      })
      expect(second.emit).not.toHaveBeenCalled()
      const server = reading("server", { observedAt: Date.now() })
      startup.resolve(server)
      await vi.advanceTimersByTimeAsync(0)
      expect(await first.handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
      expect(await second.handlers.getStatus({ sessionID: "two" })).toMatchObject({ server })
      expect(second.emit.mock.calls).toEqual([["status", {}]])
      expect(readBattery).toHaveBeenCalledOnce()
    } finally {
      await first.cleanup?.()
      await second?.cleanup?.()
      startup.resolve(reading("server"))
      await vi.advanceTimersByTimeAsync(0)
    }
  })

  it("keeps status and empty signals flowing over multiple deadlines without starting another physical probe", async () => {
    vi.useFakeTimers({ now: start })
    const startup = deferredReading()
    vi.mocked(readBattery).mockReturnValue(startup.promise)
    const { cleanup, handlers, getHook, emit } = await setupPlugin({ refreshSeconds: 3, staleAfterSeconds: 60 })
    try {
      let result: unknown
      void handlers.getStatus({ sessionID: "one" }).then((value) => { result = value })
      const draft: TestDraft = { sessionID: "one", system: [] }
      void getHook("context")(draft)
      await vi.advanceTimersByTimeAsync(0)
      expect(result).toMatchObject({ client: unknown("client"), server: unknown("server") })
      expect(draft.system[0]?.text).toContain("server: power=unknown")
      await vi.advanceTimersByTimeAsync(9_999)
      expect(emit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(emit.mock.calls).toEqual([["status", {}]])
      expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({
        server: { ...unknown("server"), detail: "Battery probe timed out" },
      })
      await vi.advanceTimersByTimeAsync(23_000)
      expect(readBattery).toHaveBeenCalledOnce()
      expect(emit.mock.calls).toEqual(Array.from({ length: 9 }, () => ["status", {}]))
      expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
    } finally {
      await cleanup?.()
      startup.resolve(reading("server"))
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it("recovers only after the timed-out physical probe settles and still discards its result", async () => {
    vi.useFakeTimers({ now: start })
    const stuck = deferredReading()
    const recovery = deferredReading()
    const unloading = deferredReading()
    vi.mocked(readBattery)
      .mockResolvedValueOnce(reading("server"))
      .mockReturnValueOnce(stuck.promise)
      .mockReturnValueOnce(recovery.promise)
      .mockReturnValueOnce(unloading.promise)
    const { cleanup, getHook, handlers, emit, disposeRpc } = await setupPlugin({
      refreshSeconds: 3, staleAfterSeconds: 60,
    })
    const draft: TestDraft = { sessionID: "one", system: [] }
    try {
      await vi.advanceTimersByTimeAsync(12_999)
      await getHook("context")(draft)
      expect(draft.system[0]?.text).toContain("level=45%")
      expect(readBattery).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      await getHook("context")(draft)
      expect(draft.system[0]?.text).toContain("server: power=unknown")
      expect(emit.mock.calls).toEqual([["status", {}], ["status", {}]])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(readBattery).toHaveBeenCalledTimes(2)
      expect(emit.mock.calls).toEqual(Array.from({ length: 4 }, () => ["status", {}]))
      stuck.resolve(reading("server", { observedAt: Date.now(), percent: 99 }))
      await vi.advanceTimersByTimeAsync(0)
      expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
      expect(emit).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(readBattery).toHaveBeenCalledTimes(3)
      recovery.resolve(reading("server", { observedAt: Date.now(), percent: 55 }))
      await vi.advanceTimersByTimeAsync(0)
      await getHook("context")(draft)
      expect(draft.system[0]?.text).toContain("level=55%")
      await vi.advanceTimersByTimeAsync(3_000)
      expect(readBattery).toHaveBeenCalledTimes(4)
    } finally {
      await cleanup?.()
      stuck.resolve(reading("server"))
      recovery.resolve(reading("server"))
    }
    expect(disposeRpc).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    const eventCount = emit.mock.calls.length
    unloading.resolve(reading("server", { observedAt: Date.now(), percent: 100 }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(emit).toHaveBeenCalledTimes(eventCount)
    expect(readBattery).toHaveBeenCalledTimes(4)
    expect(await handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: { percent: 55 } })
  })

  it("does not multiply physical probes when the plugin is reloaded during a blocked read", async () => {
    vi.useFakeTimers({ now: start })
    const stuck = deferredReading()
    vi.mocked(readBattery).mockReturnValueOnce(stuck.promise)
      .mockImplementation(async () => reading("server", { observedAt: Date.now(), percent: 55 }))
    const first = await setupPlugin()
    let second: Awaited<ReturnType<typeof setupPlugin>> | undefined
    try {
      await first.cleanup?.()
      second = await setupPlugin()
      await vi.advanceTimersByTimeAsync(12_000)
      expect(readBattery).toHaveBeenCalledOnce()
      expect(await second.handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: unknown("server") })
      expect(first.emit).not.toHaveBeenCalled()
      stuck.resolve(reading("server", { observedAt: Date.now(), percent: 99 }))
      await vi.advanceTimersByTimeAsync(2_000)
      expect(readBattery).toHaveBeenCalledTimes(2)
      expect(await second.handlers.getStatus({ sessionID: "one" })).toMatchObject({ server: { percent: 55 } })
      expect(first.emit).not.toHaveBeenCalled()
    } finally {
      await first.cleanup?.()
      await second?.cleanup?.()
      stuck.resolve(reading("server"))
      await vi.advanceTimersByTimeAsync(0)
    }
  })
})
