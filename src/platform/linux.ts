import type { BatteryReading } from "../shared/battery"
import type { BatteryFilesystem, BatterySnapshot, RunCommand } from "./index"

const root = "/sys/class/power_supply"
const service = "org.freedesktop.UPower"
const objectPath = "/org/freedesktop/UPower"
const displayDevice = `${objectPath}/devices/DisplayDevice`
const busArgs = ["--system", "--json=short", "call", service]
const properties = "org.freedesktop.DBus.Properties"

function parseStatus(status: string | null): BatteryReading["chargeStatus"] {
  switch (status?.toLowerCase()) {
    case "charging": return "charging"
    case "discharging": return "discharging"
    case "full": return "full"
    default: return "unknown"
  }
}

function parseBusReply(output: string, type: string): unknown {
  try {
    const reply = JSON.parse(output) as { type?: unknown, data?: unknown } | null
    if (reply?.type === type && Array.isArray(reply.data) && reply.data.length === 1) return reply.data[0]
  } catch {
    return undefined
  }
}

function variantValue(variant: unknown, type: string): unknown {
  if (typeof variant !== "object" || variant === null) return undefined
  const field = variant as { type?: unknown, data?: unknown }
  return field.type === type ? field.data : undefined
}

export function parseUPower(output: string, readAt: number): (BatterySnapshot & { observedAt: number }) | null {
  const reply = parseBusReply(output, "a{sv}")
  if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return null
  const device = reply as Record<string, unknown>
  const seconds = variantValue(device.UpdateTime, "t")
  if (typeof seconds !== "number") return null
  const observedAt = seconds * 1_000
  if (!Number.isInteger(seconds) || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > readAt) return null

  const kind = variantValue(device.Type, "u")
  if (kind === 1 || kind === 3) return { detail: "No system battery detected", observedAt }
  if (kind !== 2) return null
  const present = variantValue(device.IsPresent, "b")
  if (present === false) return { detail: "No system battery detected", observedAt }
  const capacity = variantValue(device.Percentage, "d")
  if (present !== true || typeof capacity !== "number" || !Number.isFinite(capacity) || capacity < 0 || capacity > 100) return null

  const state = variantValue(device.State, "u")
  const chargeStatus = state === 1 ? "charging" : state === 2 ? "discharging" : state === 4 ? "full" : "unknown"
  return { powerSource: "unknown", chargeStatus, percent: Math.round(capacity), observedAt }
}

async function readSysfs(fs: BatteryFilesystem): Promise<BatterySnapshot | null> {
  const devices = await fs.readdir(root)
  const entries = await Promise.all(devices.map(async (device) => {
    const read = async (field: string) => fs.readFile(`${root}/${device}/${field}`).then(
      (value) => value.trim(),
      () => null,
    )
    const type = await read("type")
    if (type === "Mains" || type === "Wireless" || type === "USB" || type?.startsWith("USB_")) {
      const [scope, online] = await Promise.all([read("scope"), read("online")])
      if (scope === "Device") return { type: "ignored" as const }
      // Une prise USB sans portée système explicite peut alimenter un périphérique.
      if (type !== "Mains" && scope !== "System") {
        return { type: online === "0" ? "ignored" as const : "unreadable" as const }
      }
      return { type: "input" as const, online }
    }
    if (type !== "Battery") return { type: type === null ? "unreadable" as const : "ignored" as const }

    const [scope, present] = await Promise.all([read("scope"), read("present")])
    if (scope === "Device" || present === "0") return { type: "ignored" as const }
    const [status, capacity] = await Promise.all([read("status"), read("capacity")])
    return {
      type: "battery" as const,
      status: parseStatus(status),
      percent: capacity !== null && /^\d{1,3}$/.test(capacity) && Number(capacity) <= 100
        ? Number(capacity) : null,
    }
  }))

  const batteries = entries.filter((entry) => entry.type === "battery")
  const inputs = entries.filter((entry) => entry.type === "input")
  const uncertain = entries.some((entry) => entry.type === "unreadable")
  if (batteries.length === 0) {
    return uncertain ? null : { detail: "No system battery detected" }
  }

  // Sans capacité énergétique homogène, on moyenne les pourcentages seulement s’ils sont tous lisibles.
  const percent = batteries.every((battery) => battery.percent !== null)
    ? Math.round(batteries.reduce((sum, battery) => sum + (battery.percent ?? 0), 0) / batteries.length)
    : null
  const charging = batteries.some((battery) => battery.status === "charging")
  const discharging = batteries.some((battery) => battery.status === "discharging")
  const chargeStatus = charging && !discharging ? "charging" : discharging && !charging ? "discharging"
    : batteries.every((battery) => battery.status === "full") ? "full" : "unknown"
  const powerSource = inputs.some((entry) => entry.online === "1" || entry.online === "2") ? "ac"
    : !uncertain && inputs.length > 0 && inputs.every((entry) => entry.online === "0") ? "battery" : "unknown"
  return powerSource === "unknown" && chargeStatus === "unknown" && percent === null
    ? null : { powerSource, chargeStatus, percent }
}

export async function readLinux(
  fs: BatteryFilesystem, run: RunCommand, now: () => number,
): Promise<BatterySnapshot | null> {
  const sysfs = await readSysfs(fs).catch(() => null)
  const direct = sysfs && !("detail" in sysfs) ? sysfs : null
  if (direct && direct.percent !== null && direct.powerSource !== "unknown") return direct

  const fallback = await run("busctl", [...busArgs, displayDevice, properties, "GetAll", "s", `${service}.Device`])
    .then((output) => parseUPower(output, now()), () => null)
  if (!fallback || "detail" in fallback) return sysfs ?? fallback
  if (!direct || direct.powerSource === "unknown") {
    const output = await run("busctl", [...busArgs, objectPath, properties, "Get", "ss", service, "OnBattery"])
      .catch(() => "")
    const onBattery = variantValue(parseBusReply(output, "v"), "b")
    // L’absence de décharge signalée par UPower ne prouve pas la présence du secteur.
    if (onBattery === true) fallback.powerSource = "battery"
  }
  if (!direct) return fallback

  const powerSource = direct.powerSource === "unknown" ? fallback.powerSource : direct.powerSource
  const chargeStatus = direct.chargeStatus === "unknown" ? fallback.chargeStatus : direct.chargeStatus
  const percent = direct.percent ?? fallback.percent
  if (powerSource === direct.powerSource && chargeStatus === direct.chargeStatus && percent === direct.percent) return direct
  // Le champ le plus ancien détermine la fraîcheur de toute lecture composite.
  return { powerSource, chargeStatus, percent, observedAt: fallback.observedAt }
}
