import { describe, expect, it, vi } from "vitest"
import { readBattery } from "../../src/platform"
import { parseWindows } from "../../src/platform/windows"

describe("Windows battery", () => {
  it("uses the charging flag even when another flag is also set", () => {
    expect(parseWindows("1,9,92\r\n")).toEqual({
      powerSource: "ac", chargeStatus: "charging", percent: 92,
    })
  })

  it("reports discharging at 100% when unplugged", () => {
    expect(parseWindows("0,1,100")).toEqual({
      powerSource: "battery", chargeStatus: "discharging", percent: 100,
    })
    expect(parseWindows("1,1,100")).toEqual({
      powerSource: "ac", chargeStatus: "full", percent: 100,
    })
  })

  it("does not interpret the unknown flag as charging or absent", () => {
    expect(parseWindows("255,255,255")).toEqual({
      powerSource: "unknown", chargeStatus: "unknown", percent: null,
    })
    expect(parseWindows("1,255,74")).toEqual({
      powerSource: "ac", chargeStatus: "unknown", percent: 74,
    })
  })

  it("rejects malformed and out-of-range readings", () => {
    expect(parseWindows("1,8,90\nerror")).toBeNull()
    expect(parseWindows("1,8,101")).toBeNull()
    expect(parseWindows("2,1,80")).toBeNull()
  })

  it("reports no battery even with AC connected", async () => {
    const run = vi.fn(async () => "1,128,255")
    const now = () => 1_800_000_000_000
    await expect(readBattery("server", { platform: "win32", run, now })).resolves.toMatchObject({
      source: "server", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: now(),
    })
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/powershell\.exe$/i), expect.arrayContaining([
      "-NoProfile", "-NonInteractive", expect.stringContaining("GetSystemPowerStatus"),
    ]))
  })

  it("returns unknown when the command is unavailable or times out", async () => {
    const run = vi.fn().mockRejectedValue(new Error("ETIMEDOUT"))
    await expect(readBattery("client", { platform: "win32", run })).resolves.toMatchObject({
      source: "client", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
    })
  })
})
