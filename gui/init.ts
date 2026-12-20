import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { BatterySessionInput, ClientBatteryReport } from "../src/rpc"
import { BatteryClientError, createBatteryClient, formatBatteryView, rpcStatusEvent, unknownReading } from "./client"

const rpcID = "battery-guard"
type Reading = ClientBatteryReport["reading"]
type Snapshot = Pick<Reading, "percent" | "chargeStatus" | "powerSource">

// Le sandbox Desktop n’a ni Node ni accès aux modules hors de gui/. Le serveur reste l’autorité de politique.
function timing(options: Readonly<Record<string, unknown>>) {
  const { refreshSeconds = 60, staleAfterSeconds = 180 } = options
  const valid = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
  if (!valid(refreshSeconds) || refreshSeconds > Math.floor(2_147_483_647 / 1000) || !valid(staleAfterSeconds)) {
    throw new BatteryClientError("inactive")
  }
  return { refreshMs: refreshSeconds * 1000, staleMs: staleAfterSeconds * 1000 }
}

function chargeStatus(value: string): Reading["chargeStatus"] {
  switch (value.trim().toLowerCase()) {
    case "charging": return "charging"
    case "discharging": return "discharging"
    case "charged":
    case "full": return "full"
    default: return "unknown"
  }
}

function macOS(output: string): Snapshot | undefined {
  const [header, ...lines] = output.trim().split(/\r?\n/)
  const source = /^Now drawing from ['"]?(AC|Battery|UPS) Power['"]?$/.exec(header.trim())
  const battery = lines.find((line) => /^\s*-?InternalBattery\b/.test(line) && !/\bpresent:\s*false\b/i.test(line))
  const fields = battery && /(?:^|\s)(\d{1,3})%;\s*([^;]*)/.exec(battery)
  if (!source || !fields || Number(fields[1]) > 100) return
  return {
    powerSource: source[1] === "AC" ? "ac" : source[1] === "Battery" ? "battery" : "unknown",
    percent: Number(fields[1]),
    chargeStatus: chargeStatus(fields[2]),
  }
}

// Appel Win32 local ; ne dépend pas de WMI ni de la présence d’un shell OpenCode.
const windowsCommand = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class BatteryGuardPowerStatus {
  [StructLayout(LayoutKind.Sequential)]
  public struct Status {
    public byte ACLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag;
    public uint BatteryLifeTime, BatteryFullLifeTime;
  }
  [DllImport("kernel32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool GetSystemPowerStatus(out Status status);
}
'@
$status = New-Object 'BatteryGuardPowerStatus+Status'
if (-not [BatteryGuardPowerStatus]::GetSystemPowerStatus([ref]$status)) { throw 'Battery probe failed' }
"$($status.ACLineStatus),$($status.BatteryFlag),$($status.BatteryLifePercent)"
`

function windows(output: string): Snapshot | undefined {
  const fields = /^(\d{1,3}),(\d{1,3}),(\d{1,3})$/.exec(output.trim())
  if (!fields) return
  const [ac, flag, capacity] = fields.slice(1).map(Number)
  if (![0, 1, 255].includes(ac) || flag > 255 || (flag !== 255 && (flag & 128) !== 0) ||
      (capacity > 100 && capacity !== 255)) return
  const percent = capacity === 255 ? null : capacity
  const powerSource = ac === 1 ? "ac" : ac === 0 ? "battery" : "unknown"
  return {
    powerSource, percent,
    chargeStatus: flag === 255 ? "unknown" : (flag & 8) !== 0 ? "charging"
      : powerSource === "battery" ? "discharging" : powerSource === "ac" && percent === 100 ? "full" : "unknown",
  }
}

// Aucune entrée utilisateur ou distante n’est interpolée dans cette sonde sysfs.
const linuxCommand = `
field() { if [ -r "$1" ]; then IFS= read -r value < "$1" && printf '%s' "$value"; fi; }
for device in /sys/class/power_supply/*; do
  [ -d "$device" ] || continue
  printf '%s|%s|%s|%s|%s|%s\\n' "$(field "$device/type")" "$(field "$device/scope")" \\
    "$(field "$device/present")" "$(field "$device/capacity")" "$(field "$device/status")" "$(field "$device/online")"
done`

function linux(output: string): Snapshot | undefined {
  const batteries: { capacity: number | null; charge: Reading["chargeStatus"] }[] = []
  const supplies: string[] = []
  let uncertain = false
  for (const line of output.trim().split(/\r?\n/)) {
    if (!line) continue
    const [type, scope, present, capacity, charge, online] = line.split("|")
    if (scope === "Device") continue
    if (type === "Battery" && present !== "0") {
      batteries.push({
        capacity: /^\d{1,3}$/.test(capacity) && Number(capacity) <= 100 ? Number(capacity) : null,
        charge: chargeStatus(charge),
      })
    } else if (type === "Mains" || (scope === "System" && /^(Wireless|USB(?:_.*)?)$/.test(type))) {
      supplies.push(online)
    } else if (!type || (/^(Wireless|USB(?:_.*)?)$/.test(type) && online !== "0")) {
      uncertain = true
    }
  }
  if (!batteries.length) return
  const charging = batteries.some((battery) => battery.charge === "charging")
  const discharging = batteries.some((battery) => battery.charge === "discharging")
  return {
    powerSource: supplies.some((online) => online === "1" || online === "2") ? "ac"
      : !uncertain && supplies.length && supplies.every((online) => online === "0") ? "battery" : "unknown",
    chargeStatus: charging !== discharging ? charging ? "charging" : "discharging"
      : batteries.every((battery) => battery.charge === "full") ? "full" : "unknown",
    percent: batteries.every((battery) => battery.capacity !== null)
      ? Math.round(batteries.reduce((sum, battery) => sum + (battery.capacity ?? 0), 0) / batteries.length) : null,
  }
}

function probe(platform: Platform): { program: string; args: string[]; parse: (output: string) => Snapshot | undefined } {
  switch (platform) {
    case "macos": return { program: "/usr/bin/pmset", args: ["-g", "batt"], parse: macOS }
    case "windows": return { program: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", windowsCommand], parse: windows }
    case "linux": return { program: "/bin/sh", args: ["-c", linuxCommand], parse: linux }
    default: throw new BatteryClientError("unsupported")
  }
}

function supported(contract: string): boolean {
  const match = /^1\.(\d+)$/.exec(contract)
  return match !== null && Number(match[1]) >= 22
}

function getOutput(response: ServerResponse<unknown>): unknown {
  const body = response.json
  const record = body && typeof body === "object" ? body as Record<string, unknown> : undefined
  if (!response.ok) {
    // Le contrat OpenCode sérialise RpcError avec son tag et son code sur HTTP 400.
    if (response.status === 401 || response.status === 403 || response.status === 404 ||
        (response.status === 400 && record?._tag === "RpcError" && record.type === "rpc.unavailable")) {
      throw new BatteryClientError("inactive")
    }
    throw new BatteryClientError("unavailable")
  }
  return record?.output
}

export default plugin.defineWindow((ctx) => {
  let label = "Battery Guard: unsupported host"
  const changed = ctx.CreateSignal()
  const slot = ctx.AddSlot({
    id: "status",
    at: "window.right",
    render: (view) => view.Memo("battery", changed.Version(), () => ui.text(label)),
  })
  if (!supported(ctx.contract)) return

  function show(value: string) {
    if (label === value) return
    label = value
    changed.Fire()
  }

  const cleanup: (() => void)[] = []
  try {
    const app = ctx.GetService("App")
    const servers = ctx.GetService("Servers")
    const server = ctx.GetService("Server")
    const system = ctx.GetService("System")
    if (!app.Route || !app.RouteChanged || !servers.Current) return
    const hasRpc = typeof server.RpcAsync === "function"
    const { refreshMs, staleMs } = timing(ctx.options)
    const battery = createBatteryClient({
      now: () => system.Now(),
      staleMs,
      changed: () => show(formatBatteryView(battery.view())),
      sample: async () => {
        let processService: ProcessService
        try {
          processService = ctx.GetService("Process")
        } catch {
          throw new BatteryClientError("inactive")
        }
        if (!processService?.RunAsync) throw new BatteryClientError("unsupported")
        const { program, args, parse } = probe(app.Platform)
        const output = await processService.RunAsync({ program, args, timeout: 8, env: { LC_ALL: "C" } })
        // L’autorisation se décide à l’accès au service ; une exécution en échec ne fournit aucun relevé.
        if (output.timedOut || !output.ok) throw new BatteryClientError("unavailable")
        const snapshot = parse(output.stdout)
        return snapshot ? { source: "client", ...snapshot, observedAt: system.Now() } : unknownReading()
      },
    })
    cleanup.push(() => battery.stop())
    let activeKey = ""
    let disconnectedServer: string | null = null
    let stopped = false
    function stop() {
      if (stopped) return
      stopped = true
      for (const dispose of cleanup) dispose()
      slot.Withdraw()
    }
    task.signal.addEventListener("abort", stop, { once: true })

    async function rpcCall(method: "getStatus" | "reportClient", input: BatterySessionInput | ClientBatteryReport, options: ServerRequestOptions) {
      const response = await server.RpcAsync<unknown, typeof input>(rpcID, method, input, options)
      return getOutput(response)
    }

    function currentServer() {
      return app.Route().server ?? servers.Current()
    }

    function sync(force = false) {
      if (stopped) return
      const route = app.Route()
      const key = route.server ?? servers.Current()
      const sessionID = route.kind === "session" ? route.sessionId : undefined
      const local = !!key && servers.List().some((entry) => entry.key === key && entry.isLocal === true)
      const live = key !== disconnectedServer && server.IsLive()
      const identity = JSON.stringify([key, sessionID, route.directory, local, live])
      if (!force && activeKey === identity) return
      activeKey = identity
      const options = { server: key ?? undefined, directory: route.directory, timeout: 10 }
      return battery.select(key && sessionID && live && hasRpc ? {
        sessionID,
        get: (input) => rpcCall("getStatus", input, options),
        report: (input) => rpcCall("reportClient", input, options),
      } : undefined, local, !hasRpc ? "unsupported" : !live && key ? "unavailable" : "unknown")
    }

    const routes = app.RouteChanged.Connect(async () => { await sync() })
    cleanup.push(() => routes.Disconnect())
    const list = servers.Changed.Connect(async () => { await sync() })
    cleanup.push(() => list.Disconnect())
    const connection = server.Connected.Connect(async (connected) => {
      const key = currentServer()
      if (!connected) disconnectedServer = key
      else if (disconnectedServer === key) disconnectedServer = null
      await sync(true)
    })
    cleanup.push(() => connection.Disconnect())
    const ticks = server.OnEvent?.(rpcStatusEvent).Connect(async (event) => {
      if (stopped || event.type !== rpcStatusEvent) return
      if (event.serverId !== currentServer()) return
      await sync()
      await battery.fetch()
    })
    if (ticks) cleanup.push(() => ticks.Disconnect())
    const sampling = setInterval(() => task.spawn(async () => {
      const selected = sync()
      await battery.poll()
      await selected
    }), refreshMs)
    cleanup.push(() => clearInterval(sampling))
    const freshness = setInterval(battery.expire, Math.min(refreshMs, staleMs))
    cleanup.push(() => clearInterval(freshness))
    task.spawn(async () => { const selected = sync(); await battery.poll(); await selected })
  } catch {
    for (const dispose of cleanup) dispose()
    show("Battery Guard: inactive")
  }
})
