import { describe, expect, it, vi } from "vitest"
import { readBattery } from "../../src/platform"
import { parseUPower } from "../../src/platform/linux"

const root = "/sys/class/power_supply"
const updateSeconds = 1_800_000_000
const updateMillis = updateSeconds * 1_000

function upowerDevice(state: number, percent: unknown, updateTime: unknown = updateSeconds, type = 2) {
  return JSON.stringify({
    type: "a{sv}",
    data: [{
      Type: { type: "u", data: type },
      IsPresent: { type: "b", data: true },
      State: { type: "u", data: state },
      Percentage: { type: "d", data: percent },
      UpdateTime: { type: "t", data: updateTime },
    }],
  })
}

function upower(deviceReply: string, onBattery: unknown) {
  return vi.fn(async (_file: string, args: string[]) => args.includes("OnBattery")
    ? JSON.stringify({ type: "v", data: [{ type: "b", data: onBattery }] })
    : deviceReply)
}

function unavailableSysfs() {
  return { ...sysfs({}), readdir: vi.fn().mockRejectedValue(new Error("ENOENT")) }
}

function sysfs(devices: Record<string, Record<string, string>>) {
  return {
    readdir: vi.fn(async (path: string) => {
      if (path !== root) throw new Error("ENOENT")
      return Object.keys(devices)
    }),
    readFile: vi.fn(async (path: string) => {
      const [device, property] = path.slice(root.length + 1).split("/")
      const value = devices[device]?.[property]
      if (value === undefined) throw new Error("ENOENT")
      return `${value}\n`
    }),
  }
}

describe("Linux battery", () => {
  it("uses sysfs for charging without calling the fallback", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", present: "1", status: "Charging", capacity: "33" },
      AC: { type: "Mains", online: "1" },
    })
    const run = vi.fn()
    const now = () => 1_800_000_000_000
    await expect(readBattery("server", { platform: "linux", fs, run, now })).resolves.toEqual({
      source: "server", powerSource: "ac", chargeStatus: "charging", percent: 33, observedAt: now(),
    })
    expect(run).not.toHaveBeenCalled()
  })

  it("keeps the source unknown without an identified input, and ignores peripheral batteries", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", status: "Discharging", capacity: "0" },
      mouse: { type: "Battery", scope: "Device", status: "Discharging", capacity: "60" },
    })
    const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
    await expect(readBattery("client", { platform: "linux", fs, run })).resolves.toMatchObject({
      source: "client", powerSource: "unknown", chargeStatus: "discharging", percent: 0,
    })
  })

  it("keeps a full battery unplugged when mains is offline", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", status: "Full", capacity: "100" },
      AC: { type: "Mains", online: "0" },
    })
    await expect(readBattery("client", { platform: "linux", fs })).resolves.toMatchObject({
      powerSource: "battery", chargeStatus: "full", percent: 100,
    })
  })

  it.each(["1", "2"])("uses a system USB-PD input online=%s despite offline Mains", async (online) => {
    const fs = sysfs({
      BAT0: { type: "Battery", status: "Full", capacity: "100" },
      AC: { type: "Mains", online: "0" },
      PD: { type: "USB_PD", scope: "System", online },
    })
    const run = vi.fn()
    await expect(readBattery("client", { platform: "linux", fs, run })).resolves.toMatchObject({
      powerSource: "ac", chargeStatus: "full", percent: 100,
    })
    expect(run).not.toHaveBeenCalled()
  })

  it.each([["Device", "battery"], ["Unknown", "unknown"]])(
    "does not count an online USB port with scope %s as a system input", async (scope, powerSource) => {
      const fs = sysfs({
        BAT0: { type: "Battery", status: "Full", capacity: "100" },
        AC: { type: "Mains", online: "0" },
        USB: { type: "USB", scope, online: "1" },
      })
      const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
      await expect(readBattery("client", { platform: "linux", fs, run })).resolves.toMatchObject({ powerSource })
    },
  )

  it("preserves the known source when sysfs capacity is malformed and UPower is unavailable", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", status: "Discharging", capacity: "200" },
      AC: { type: "Mains", online: "0" },
    })
    const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
    await expect(readBattery("server", { platform: "linux", fs, run })).resolves.toMatchObject({
      powerSource: "battery", chargeStatus: "discharging", percent: null,
    })
  })

  it("reports unknown when no system battery is present and the fallback is unavailable", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", present: "0" },
      mouse: { type: "Battery", scope: "Device", capacity: "83" },
      AC: { type: "Mains", online: "1" },
    })
    const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
    const now = () => 1_800_000_000_000
    await expect(readBattery("server", { platform: "linux", fs, run, now })).resolves.toMatchObject({
      powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: now(),
    })
    expect(run).toHaveBeenCalledWith("busctl", expect.arrayContaining([
      "org.freedesktop.UPower", "/org/freedesktop/UPower/devices/DisplayDevice", "GetAll",
    ]))
  })

  it("reads the UPower display battery if sysfs cannot be read", async () => {
    const run = upower(upowerDevice(1, 33.6), false)
    await expect(readBattery("server", {
      platform: "linux", fs: unavailableSysfs(), run, now: () => updateMillis + 1_000,
    })).resolves.toMatchObject({
      powerSource: "unknown", chargeStatus: "charging", percent: 34, observedAt: updateMillis,
    })
  })

  it("uses OnBattery even when the cached display battery is fully charged", async () => {
    const run = upower(upowerDevice(4, 100), true)
    await expect(readBattery("server", {
      platform: "linux", fs: unavailableSysfs(), run, now: () => updateMillis + 1_000,
    })).resolves.toMatchObject({
      powerSource: "battery", chargeStatus: "full", percent: 100, observedAt: updateMillis,
    })
    expect(run).toHaveBeenCalledWith("busctl", expect.arrayContaining([
      "/org/freedesktop/UPower", "Get", "org.freedesktop.UPower", "OnBattery",
    ]))
  })

  it("keeps the source unknown when the battery is full but OnBattery is false without sysfs", async () => {
    const run = upower(upowerDevice(4, 100), false)
    await expect(readBattery("server", {
      platform: "linux", fs: unavailableSysfs(), run, now: () => updateMillis + 1_000,
    })).resolves.toMatchObject({
      powerSource: "unknown", chargeStatus: "full", percent: 100, observedAt: updateMillis,
    })
  })

  it("does not extend the expiry of a charging cache when the same snapshot is read again", async () => {
    const run = upower(upowerDevice(1, 80), false)
    let readTime = updateMillis + 1_000
    const adapters = { platform: "linux" as const, fs: unavailableSysfs(), run, now: () => readTime }
    const staleAfterMillis = 60_000
    const first = await readBattery("server", adapters)
    expect(first).toMatchObject({ powerSource: "unknown", chargeStatus: "charging", observedAt: updateMillis })
    expect(readTime - first.observedAt).toBeLessThan(staleAfterMillis)
    readTime += staleAfterMillis
    const second = await readBattery("server", adapters)
    expect(second.observedAt).toBe(first.observedAt)
    expect(readTime - second.observedAt).toBeGreaterThan(staleAfterMillis)
  })

  it("does not give a cached percentage the timestamp of a direct sysfs source", async () => {
    const fs = sysfs({
      BAT0: { type: "Battery", status: "Discharging", capacity: "200" },
      AC: { type: "Mains", online: "0" },
    })
    const run = upower(upowerDevice(1, 92), false)
    await expect(readBattery("server", {
      platform: "linux", fs, run, now: () => updateMillis + 120_000,
    })).resolves.toMatchObject({
      powerSource: "battery", chargeStatus: "discharging", percent: 92, observedAt: updateMillis,
    })
  })

  it.each([null, "1800000000", 0, updateSeconds + 10])(
    "discards cached fields when UpdateTime is invalid: %s", async (timestamp) => {
      const run = upower(upowerDevice(1, 80, timestamp), false)
      await expect(readBattery("server", {
        platform: "linux", fs: unavailableSysfs(), run, now: () => updateMillis + 1_000,
      })).resolves.toMatchObject({
        powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
      })
    },
  )

  it("never substitutes the charging state for an unavailable OnBattery", async () => {
    const run = upower(upowerDevice(1, 80), null)
    await expect(readBattery("server", {
      platform: "linux", fs: unavailableSysfs(), run, now: () => updateMillis + 1_000,
    })).resolves.toMatchObject({
      powerSource: "unknown", chargeStatus: "charging", percent: 80, observedAt: updateMillis,
    })
  })

  it("reports no observation if both sysfs and UPower fail", async () => {
    const fs = { ...sysfs({}), readdir: vi.fn().mockRejectedValue(new Error("ENOENT")) }
    const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
    await expect(readBattery("server", { platform: "linux", fs, run })).resolves.toMatchObject({
      source: "server", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
    })
  })

  it("does not use malformed UPower data or a UPS; a full battery alone does not imply AC", () => {
    expect(parseUPower(upowerDevice(2, "NaN"), updateMillis)).toBeNull()
    expect(parseUPower("broken output", updateMillis)).toBeNull()
    expect(parseUPower(upowerDevice(2, 70, updateSeconds, 3), updateMillis)).toMatchObject({
      detail: expect.any(String),
    })
    expect(parseUPower(upowerDevice(4, 100), updateMillis)).toEqual({
      powerSource: "unknown", chargeStatus: "full", percent: 100, observedAt: updateMillis,
    })
  })
})
