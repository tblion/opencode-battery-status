import { execFile } from "node:child_process"
import { readdir, readFile } from "node:fs/promises"
import type { BatteryReading } from "../shared/battery"
import { readLinux } from "./linux"
import { readMacOS } from "./macos"
import { readWindows } from "./windows"

export type BatterySnapshot = (
  Pick<BatteryReading, "powerSource" | "chargeStatus" | "percent"> | { detail: string }
) & { observedAt?: number }
export type RunCommand = (file: string, args: string[]) => Promise<string>
export interface BatteryFilesystem {
  readdir(path: string): Promise<string[]>
  readFile(path: string): Promise<string>
}

interface BatteryAdapters {
  platform?: NodeJS.Platform
  run?: RunCommand
  fs?: BatteryFilesystem
  now?: () => number
}

const runCommand: RunCommand = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, {
    encoding: "utf8",
    timeout: 8_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
    windowsHide: true,
    env: { ...process.env, LC_ALL: "C" },
  }, (error, stdout) => error ? reject(error) : resolve(stdout))
})

const filesystem: BatteryFilesystem = { readdir, readFile: (path) => readFile(path, "utf8") }

export async function readBattery(
  source: BatteryReading["source"],
  { platform = process.platform, run = runCommand, fs = filesystem, now = Date.now }: BatteryAdapters = {},
): Promise<BatteryReading> {
  const unknown: BatteryReading = {
    source, powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
  }
  try {
    let snapshot: BatterySnapshot | null
    switch (platform) {
      case "darwin": snapshot = await readMacOS(run); break
      case "win32": snapshot = await readWindows(run); break
      case "linux": snapshot = await readLinux(fs, run, now); break
      default: return { ...unknown, detail: "Unsupported battery platform" }
    }
    return snapshot === null
      ? { ...unknown, detail: "No usable battery observation" }
      : { ...unknown, ...snapshot, observedAt: snapshot.observedAt ?? now() }
  } catch {
    return { ...unknown, detail: "Battery probe unavailable" }
  }
}
