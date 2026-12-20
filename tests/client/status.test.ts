import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Plugin } from "@opencode/plugin"
import type { BatteryGuardRpc, BatterySessionInput, BatteryStatus, ClientBatteryReport } from "../../src/rpc"
import serverPlugin from "../../src/server"

const mocks = vi.hoisted(() => ({
  effects: new Set<() => void>(),
  readBattery: vi.fn(),
}))
vi.mock("@opencode/plugin/tui", () => ({ Plugin: { define: (definition: unknown) => definition } }))
vi.mock("@opencode/plugin", async (original) => ({
  ...await original<typeof import("@opencode/plugin")>(),
  default: { defineWindow: (setup: unknown) => setup },
}))
vi.mock("@opencode/ui", () => ({ default: { text: (text: string) => text } }))
vi.mock("solid-js", () => ({
  createRoot: (fn: (dispose: () => void) => unknown) => fn(() => mocks.effects.clear()),
  createEffect: (fn: () => void) => { mocks.effects.add(fn); fn() },
  createSignal: (value: string) => [() => value, (next: string) => { value = next }],
}))
vi.mock("@opentui/solid/jsx-runtime", () => ({
  jsx: (_element: string, props: { children: string }) => ({ text: () => props.children }),
}))
vi.mock("../../src/platform", () => ({ readBattery: mocks.readBattery }))

const now = 1_800_000_000_000
const client = { source: "client", powerSource: "battery", chargeStatus: "discharging", percent: 63, observedAt: now } as const
const server = { source: "server", powerSource: "ac", chargeStatus: "full", percent: 100, observedAt: now } as const
const unknown = { powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0 } as const

function signal<T extends unknown[]>() {
  const callbacks = new Set<(...args: T) => void>()
  return {
    Connect(callback: (...args: T) => void) {
      callbacks.add(callback)
      return { Disconnect: () => callbacks.delete(callback) }
    },
    fire: (...args: T) => { for (const callback of callbacks) callback(...args) },
  }
}

type DesktopReply = { ok: boolean; status: number; json?: unknown; error?: string }
type DesktopRpc = (id: string, method: string, input: unknown, options: unknown) => Promise<DesktopReply>
type RpcErrorBody = { _tag: string; type: string; message: string }
type ProcessReply = { ok: boolean; stdout: string; timedOut?: boolean; error?: string }
type PermissionHook = Parameters<Plugin.Context["permission"]["hook"]>[1]

async function desktop({
  contract = "1.22", local = false, declined = false, rpcStatus = 200, rpcError = undefined as RpcErrorBody | undefined,
  initialSession = "gui-a", localOutput = "Now drawing from 'Battery Power'\n -InternalBattery-0 63%; discharging; present: true",
  failProcess = false, rpcHandler = undefined as DesktopRpc | undefined,
} = {}) {
  const entry: string = "../../gui/init.ts"
  const { default: setup } = await import(entry)
  let status: BatteryStatus = { client, server }
  let serverKey = "remote"
  let sessionID = initialSession
  const route = () => ({ kind: sessionID ? "session" : "home", server: serverKey, sessionId: sessionID, directory: "/work" })
  const routeChanged = signal<[ReturnType<typeof route>]>()
  const serversChanged = signal<[]>()
  const statusEvent = signal<[unknown]>()
  const connected = signal<[boolean]>()
  const rpc = vi.fn<DesktopRpc>(rpcHandler ?? (async (_id, method) => ({
    ok: rpcStatus === 200, status: rpcStatus, json: rpcError ?? { output: method === "getStatus" ? status : {} },
  })))
  const probe = vi.fn(async (): Promise<ProcessReply> => {
    if (failProcess) throw new Error("local process failed")
    return { ok: true, stdout: localOutput }
  })
  let slot: { at: string; render: (view: unknown) => string } | undefined
  const abort = new AbortController()
  vi.stubGlobal("task", {
    signal: abort.signal,
    spawn: (fn: () => Promise<void>) => { void fn() },
  })
  const services = {
    App: { Platform: "macos", Route: route, RouteChanged: routeChanged },
    Servers: { Current: () => serverKey, List: () => [{ key: serverKey, isLocal: local }], Changed: serversChanged },
    Server: { RpcAsync: rpc, OnEvent: () => statusEvent, IsLive: () => true, Connected: connected },
    Process: { RunAsync: probe },
    System: { Now: Date.now },
  }
  setup({
    contract,
    options: { refreshSeconds: 2 },
    GetService(name: keyof typeof services) {
      if (declined && name === "Process") throw new Error("capability process not granted")
      return services[name]
    },
    AddSlot(value: typeof slot) { slot = value; return { Withdraw: () => {} } },
    CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }),
  })
  return {
    rpc, probe, slot: () => slot?.at,
    text: () => slot?.render({ Memo: (_key: string, _version: unknown, fn: () => string) => fn() }),
    update(value: BatteryStatus) {
      status = value
      statusEvent.fire({ type: "rpc.battery-guard.status", serverId: serverKey, data: { client, server } })
    },
    navigate(session: string, key = serverKey) {
      sessionID = session
      serverKey = key
      routeChanged.fire(route())
      serversChanged.fire()
    },
    connection: (online: boolean) => connected.fire(online),
    stop: () => abort.abort(),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  mocks.readBattery.mockResolvedValue(client)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  mocks.effects.clear()
})
const flush = () => vi.advanceTimersByTimeAsync(0)

describe("Battery Guard clients", () => {
  it("reports locally in the TUI and refetches only the current session on a signal or a reconnect", async () => {
    const entry: string = "../../src/tui.tsx"
    const { default: plugin } = await import(entry)
    let sessionID = "cli-a"
    let status: BatteryStatus = { client: { ...client, percent: 21 }, server }
    const reportClient = vi.fn(async () => ({}))
    const getStatus = vi.fn(async () => status)
    const events = signal<[unknown]>()
    const reconnect = signal<[]>()
    const rpc = () => ({ reportClient, getStatus })
    const slots = new Map<string, () => { text: () => string }>()
    const cleanup = plugin.setup({
      options: { refreshSeconds: 2 },
      client: { rpc },
      data: {
        on: (_name: string, fn: () => void) => {
          const connection = reconnect.Connect(fn)
          return () => connection.Disconnect()
        },
        listen: (fn: (event: unknown) => void) => {
          const connection = events.Connect(fn)
          return () => connection.Disconnect()
        },
        session: { get: () => undefined },
        location: { default: () => ({ directory: "/remote" }) },
      },
      theme: { text: { base: "test" } },
      ui: {
        router: { current: () => ({ type: "session", sessionID }) },
        slot: ({ append, render }: { append: string; render: () => { text: () => string } }) => {
          slots.set(append, render)
          return () => slots.delete(append)
        },
      },
    })
    await flush()
    const text = slots.get("home.footer.status")!().text
    expect(text()).toBe("BC 63%↓ BS 100%")
    expect(getStatus).toHaveBeenCalledWith({ sessionID: "cli-a" }, expect.objectContaining({ location: { directory: "/remote" } }))
    expect(reportClient).toHaveBeenCalledWith({ sessionID: "cli-a", reading: client }, expect.anything())

    getStatus.mockClear()
    status = { client, server: { ...server, percent: 40 } }
    events.fire({ details: { type: "rpc.battery-guard.status", data: { client, server } } })
    await flush()
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(text()).toBe("BC 63%↓ BS 40%")

    status = { client, server: { ...server, chargeStatus: "charging" } }
    events.fire({ details: { type: "rpc.battery-guard.status", data: { client, server: status.server } } })
    await flush()
    expect(text()).toBe("BC 63%↓ BS 100%↑")

    sessionID = "cli-b"
    for (const effect of mocks.effects) effect()
    await flush()
    expect(getStatus).toHaveBeenLastCalledWith({ sessionID: "cli-b" }, expect.anything())
    getStatus.mockClear()
    reconnect.fire()
    await flush()
    expect(getStatus).toHaveBeenCalledWith({ sessionID: "cli-b" }, expect.anything())
    cleanup()
    getStatus.mockClear()
    events.fire({ details: { type: "rpc.battery-guard.status", data: {} } })
    await vi.advanceTimersByTimeAsync(4000)
    expect(getStatus).not.toHaveBeenCalled()
    expect(slots.size).toBe(0)
  })

  it("reports via Desktop RPC, reads the envelope and updates after session and server changes", async () => {
    const gui = await desktop()
    await flush()
    expect(gui.slot()).toBe("window.right")
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: 100% (AC, full)")
    expect(gui.probe).toHaveBeenCalledWith(expect.objectContaining({ program: "/usr/bin/pmset", args: ["-g", "batt"] }))
    expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "reportClient", { sessionID: "gui-a", reading: client },
      expect.objectContaining({ server: "remote", directory: "/work" }))

    for (const [status, text] of [
      [{ client: { source: "client", ...unknown }, server }, "Battery client: 63% (battery, discharging) · server: 100% (AC, full)"],
      [{ client, server: { source: "server", ...unknown } }, "Battery client: 63% (battery, discharging) · server: unknown"],
      [{ client, server: { source: "server", ...unknown, observedAt: now, detail: "Stale battery observation" } }, "Battery client: 63% (battery, discharging) · server: stale"],
    ] as const) {
      gui.update(status)
      await flush()
      expect(gui.text()).toBe(text)
    }

    gui.navigate("gui-b")
    await flush()
    expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "getStatus", { sessionID: "gui-b" }, expect.objectContaining({ server: "remote" }))
    gui.navigate("gui-b", "other")
    await flush()
    expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "getStatus", { sessionID: "gui-b" }, expect.objectContaining({ server: "other" }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(gui.probe).toHaveBeenCalledTimes(2)
    gui.stop()
    gui.rpc.mockClear()
    await vi.advanceTimersByTimeAsync(4000)
    expect(gui.rpc).not.toHaveBeenCalled()
  })

  it("collapses matching readings on a Desktop server marked local, not contradictory readings", async () => {
    const gui = await desktop({ local: true })
    gui.update({ client, server: { ...client, source: "server" } })
    await flush()
    expect(gui.text()).toBe("Battery: 63% (battery, discharging)")
    gui.update({ client, server: { ...client, source: "server", powerSource: "ac" } })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: 63% (AC, discharging)")
    gui.stop()
  })

  it("keeps local Desktop RPC 400 rpc.unavailable visible beside the local reading", async () => {
    const gui = await desktop({
      local: true, rpcStatus: 400, rpcError: { _tag: "RpcError", type: "rpc.unavailable", message: "Not registered" },
    })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: inactive")
    gui.stop()
  })

  it("keeps a local Desktop server's verified reading visible when the client probe fails", async () => {
    const gui = await desktop({ local: true, failProcess: true })
    await flush()
    expect(gui.text()).toBe("Battery client: unavailable · server: 100% (AC, full)")
    gui.stop()
  })

  it("reports an explicit unknown after an AC probe times out and applies native unknownPolicy", async () => {
    mocks.readBattery.mockResolvedValue(server)
    const registration = { dispose: async () => {} }
    const register = vi.fn(async (_rpc: typeof BatteryGuardRpc, _handlers: {
      reportClient(input: ClientBatteryReport): Promise<unknown>
      getStatus(input: BatterySessionInput): Promise<BatteryStatus>
    }) => ({ ...registration, events: { emit: async () => {} } }))
    const hook = vi.fn(async (_name: "evaluate", _evaluate: PermissionHook) => registration)
    const cleanup = await serverPlugin.setup({
      options: { confirmation: "client", unknownPolicy: "ask" },
      rpc: { register },
      permission: { hook },
      session: { hook: async () => registration },
    } as unknown as Plugin.Context)
    const [[, handlers]] = register.mock.calls
    const [[, evaluate]] = hook.mock.calls
    const evaluateBuild = async () => {
      const sessionID = "gui-a" as Parameters<PermissionHook>[0]["sessionID"]
      const draft: Parameters<PermissionHook>[0] = {
        sessionID, action: "shell", resources: ["npm run build"], effect: "allow", message: "Native message",
      }
      await evaluate(draft)
      return draft
    }
    const gui = await desktop({
      local: true, localOutput: "Now drawing from 'AC Power'\n -InternalBattery-0 100%; charged; present: true",
      rpcHandler: async (_id, method, input) => ({
        ok: true, status: 200, json: {
          output: method === "reportClient"
            ? await handlers.reportClient(input as ClientBatteryReport)
            : await handlers.getStatus(input as BatterySessionInput),
        },
      }),
    })
    try {
      await flush()
      expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "reportClient", {
        sessionID: "gui-a", reading: expect.objectContaining({ source: "client", powerSource: "ac" }),
      }, expect.anything())
      expect(await evaluateBuild()).toMatchObject({ effect: "allow" })
      gui.probe.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: "" })
      await vi.advanceTimersByTimeAsync(2000)
      expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "reportClient", {
        sessionID: "gui-a", reading: { source: "client", ...unknown },
      }, expect.anything())
      expect((await handlers.getStatus({ sessionID: "gui-a" })).client).toEqual({ source: "client", ...unknown })
      expect(await evaluateBuild()).toMatchObject({
        effect: "ask", message: expect.stringMatching(/client.*unknown/i),
      })
      expect(gui.text()).toBe("Battery client: unavailable · server: 100% (AC, full)")
    } finally {
      gui.stop()
      await cleanup?.()
    }
  })

  it("does not coalesce a timed-out probe away behind an in-flight report and a newer reading", async () => {
    const gui = await desktop()
    await flush()
    let finish!: () => void
    gui.rpc.mockImplementation(async (_id, method, input) => {
      if (method === "reportClient" && (input as ClientBatteryReport).reading.observedAt === now + 2000) {
        await new Promise<void>((resolve) => { finish = resolve })
      }
      return { ok: true, status: 200, json: { output: method === "getStatus" ? { client, server } : {} } }
    })
    gui.rpc.mockClear()
    await vi.advanceTimersByTimeAsync(2000)
    gui.probe.mockResolvedValueOnce({ ok: false, timedOut: true, stdout: "" })
    await vi.advanceTimersByTimeAsync(4000)
    finish()
    await flush()
    const reports = gui.rpc.mock.calls.filter(([, method]) => method === "reportClient")
      .map(([, , input]) => (input as ClientBatteryReport).reading.observedAt)
    expect(reports).toEqual([now + 2000, 0, now + 6000])
    gui.stop()
  })

  it("uses no dummy session on Home and discards late results from an old Desktop server", async () => {
    const gui = await desktop({ initialSession: "" })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: unknown")
    expect(gui.rpc).not.toHaveBeenCalled()

    type Response = Awaited<ReturnType<typeof gui.rpc>>
    let resolve!: (response: Response) => void
    const pending = new Promise<Response>((done) => { resolve = done })
    gui.rpc.mockImplementationOnce(() => pending)
    gui.navigate("same-session", "old-server")
    await flush()
    gui.navigate("same-session", "new-server")
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: 100% (AC, full)")
    resolve({ ok: true, status: 200, json: { output: { client, server: { ...server, percent: 31 } } } })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: 100% (AC, full)")
    gui.stop()
  })

  it.each([
    [{ contract: "1.21" }, "Battery Guard: unsupported host"],
    [{ declined: true }, "Battery client: inactive · server: 100% (AC, full)"],
    [{ rpcStatus: 403 }, "Battery client: 63% (battery, discharging) · server: inactive"],
  ] as const)("shows explicit Desktop fallback for %j", async (options, expected) => {
    const gui = await desktop(options)
    await flush()
    expect(gui.text()).toBe(expected)
    gui.stop()
  })

  it.each([
    ["missing plugin", 400, { _tag: "RpcError", type: "rpc.unavailable", message: "Not registered" }, "inactive"],
    ["invalid request", 400, { _tag: "RpcError", type: "rpc.invalid_input", message: "Invalid input" }, "unavailable"],
    ["incidental message", 400, { _tag: "InvalidRequestError", type: "", message: "rpc.unavailable" }, "unavailable"],
    ["transport failure", 0, undefined, "unavailable"],
  ] as const)("classifies Desktop %s without masking local battery", async (_name, rpcStatus, rpcError, state) => {
    const gui = await desktop({ rpcStatus, rpcError })
    await flush()
    expect(gui.text()).toBe(`Battery client: 63% (battery, discharging) · server: ${state}`)
    gui.stop()
  })

  it("withdraws a previously fresh remote reading on RPC failure and recovers after a new successful fetch", async () => {
    const gui = await desktop()
    await flush()
    // L’heure du serveur n’est pas synchronisée avec celle du client.
    const skewedServer = { ...server, observedAt: now - 60 * 60 * 1000 }
    gui.update({ client, server: skewedServer })
    await flush()
    expect(gui.text()).toContain("server: 100%")
    gui.rpc.mockRejectedValueOnce(new Error("network error"))
    gui.update({ client, server: skewedServer })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: unavailable")
    gui.update({ client, server: { ...skewedServer, percent: 52 } })
    await flush()
    expect(gui.text()).toContain("server: 52% (AC, full)")
    gui.stop()
  })

  it("invalidates the remote reading on disconnect and ignores an in-flight reply", async () => {
    const gui = await desktop()
    await flush()
    expect(gui.text()).toContain("server: 100%")
    let resolve!: (response: DesktopReply) => void
    gui.rpc.mockImplementationOnce(() => new Promise<DesktopReply>((done) => { resolve = done }))
    gui.update({ client, server })
    await flush()
    gui.connection(false)
    resolve({ ok: true, status: 200, json: { output: { client, server } } })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: unavailable")
    gui.connection(true)
    await flush()
    expect(gui.text()).toContain("server: 100% (AC, full)")
    gui.stop()
  })

  it("uses the Desktop probe even when a different device last reported for the session", async () => {
    const gui = await desktop({ localOutput: "Now drawing from 'Battery Power'\n -InternalBattery-0 100%; discharging; present: true" })
    gui.update({ client: { ...client, percent: 4 }, server: { ...server, chargeStatus: "charging" } })
    await flush()
    expect(gui.text()).toBe("Battery client: 100% (battery, discharging) · server: 100% (AC, charging)")
    expect(gui.rpc).toHaveBeenCalledWith("battery-guard", "reportClient",
      { sessionID: "gui-a", reading: { ...client, percent: 100 } }, expect.anything())
    gui.update({ client, server: { ...server, percent: null, chargeStatus: "charging" } })
    await flush()
    expect(gui.text()).toBe("Battery client: 100% (battery, discharging) · server: unknown (AC, charging)")
    gui.stop()
  })

  it("shows a known remote battery when the local probe is absent or fails", async () => {
    const unavailable = await desktop({ localOutput: "" })
    await flush()
    expect(unavailable.text()).toBe("Battery client: unknown · server: 100% (AC, full)")
    unavailable.stop()

    const broken = await desktop({ failProcess: true })
    await flush()
    expect(broken.text()).toBe("Battery client: unavailable · server: 100% (AC, full)")
    broken.stop()
  })

  it("keeps a verified server reading when only reporting fails", async () => {
    const gui = await desktop()
    await flush()
    gui.rpc.mockImplementation(async (_id, method) => method === "reportClient"
      ? { ok: false, status: 403 }
      : { ok: true, status: 200, json: { output: { client, server } } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: 100% (AC, full)")
    gui.stop()
  })

  it("keeps a local reading when the status RPC reply is incompatible", async () => {
    const gui = await desktop()
    await flush()
    gui.rpc.mockResolvedValueOnce({ ok: true, status: 200, json: { output: { something: "unknown" } } })
    gui.update({ client, server })
    await flush()
    expect(gui.text()).toBe("Battery client: 63% (battery, discharging) · server: unsupported host")
    gui.stop()
  })
})
