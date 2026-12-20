import type { BatterySnapshot, RunCommand } from "./index"

export function parseMacOS(output: string): BatterySnapshot | null {
  const lines = output.trim().split(/\r?\n/)
  const power = /^Now drawing from ['"]?(AC|Battery|UPS) Power['"]?$/.exec(lines[0].trim())
  if (!power) return null

  const battery = lines.slice(1).find((line) =>
    /^\s*-?InternalBattery\b/.test(line) && !/\bpresent:\s*false\b/i.test(line),
  )
  if (!battery) return { detail: "No system battery detected" }

  const reading = /(?:^|\s)(\d{1,3})%;\s*([^;]*)/.exec(battery)
  if (!reading) return null
  const percent = Number(reading[1])
  if (percent > 100) return null

  const status = reading[2].trim()
  return {
    powerSource: power[1] === "AC" ? "ac" : power[1] === "Battery" ? "battery" : "unknown",
    chargeStatus: status === "charging" ? "charging"
      : status === "discharging" ? "discharging"
      : status === "charged" || status === "full" ? "full" : "unknown",
    percent,
  }
}

export async function readMacOS(run: RunCommand): Promise<BatterySnapshot | null> {
  return parseMacOS(await run("/usr/bin/pmset", ["-g", "batt"]))
}
