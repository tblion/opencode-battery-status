import { win32 } from "node:path"
import type { BatterySnapshot, RunCommand } from "./index"

// L’appel Win32 donne l’état secteur et la batterie système, sans dépendre de WMI.
const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class BatteryGuardPowerStatus {
    [StructLayout(LayoutKind.Sequential)]
    public struct Status {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public uint BatteryLifeTime;
        public uint BatteryFullLifeTime;
    }
    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetSystemPowerStatus(out Status status);
}
'@
$status = New-Object 'BatteryGuardPowerStatus+Status'
if (-not [BatteryGuardPowerStatus]::GetSystemPowerStatus([ref]$status)) {
    throw 'GetSystemPowerStatus failed'
}
"$($status.ACLineStatus),$($status.BatteryFlag),$($status.BatteryLifePercent)"
`

export function parseWindows(output: string): BatterySnapshot | null {
  const fields = /^(\d{1,3}),(\d{1,3}),(\d{1,3})$/.exec(output.trim())
  if (!fields) return null
  const [ac, flag, level] = fields.slice(1).map(Number)
  if (![0, 1, 255].includes(ac) || flag > 255 || (level > 100 && level !== 255)) return null

  // 255 est une sentinelle, pas un cumul des bits de BatteryFlag.
  if (flag !== 255 && (flag & 128) !== 0) return { detail: "No system battery detected" }
  const percent = level === 255 ? null : level
  const powerSource = ac === 1 ? "ac" : ac === 0 ? "battery" : "unknown"
  const chargeStatus = flag === 255 ? "unknown"
    : (flag & 8) !== 0 ? "charging"
    : powerSource === "battery" ? "discharging"
    : powerSource === "ac" && percent === 100 ? "full" : "unknown"
  return { powerSource, chargeStatus, percent }
}

export async function readWindows(run: RunCommand): Promise<BatterySnapshot | null> {
  const root = process.env.SystemRoot
  const executable = root ? win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe"
  return parseWindows(await run(executable, ["-NoProfile", "-NonInteractive", "-Command", script]))
}
