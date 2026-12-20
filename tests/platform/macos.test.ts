import { describe, expect, it, vi } from "vitest"
import { readBattery } from "../../src/platform"
import { parseMacOS } from "../../src/platform/macos"

describe("macOS battery", () => {
  const discharging = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=1234567)    64%; discharging; 3:09 remaining present: true
`

  it("parses a discharging internal battery", () => {
    expect(parseMacOS(discharging)).toEqual({
      powerSource: "battery", chargeStatus: "discharging", percent: 64,
    })
  })

  it("parses charging and plugged-in-but-not-charging separately", () => {
    const plugged = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123) 80%; "
    expect(parseMacOS(plugged + "charging; present: true")).toEqual({
      powerSource: "ac", chargeStatus: "charging", percent: 80,
    })
    expect(parseMacOS(plugged + "AC attached; not charging present: true")).toEqual({
      powerSource: "ac", chargeStatus: "unknown", percent: 80,
    })
  })

  it("does not mistake an unplugged full battery for AC power", () => {
    expect(parseMacOS("Now drawing from 'Battery Power'\n -InternalBattery-0 100%; charged;")).toEqual({
      powerSource: "battery", chargeStatus: "full", percent: 100,
    })
  })

  it("rejects malformed or out-of-range readings", () => {
    expect(parseMacOS("garbled pmset output")).toBeNull()
    expect(parseMacOS(discharging.replace("64%", "164%"))).toBeNull()
  })

  it("reports no battery if only AC and a UPS are present", async () => {
    const run = vi.fn(async () => "Now drawing from 'AC Power'\n -UPS-0 100%; charged;")
    const now = () => 1_800_000_000_000
    await expect(readBattery("client", { platform: "darwin", run, now })).resolves.toMatchObject({
      source: "client", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: now(),
    })
    expect(run).toHaveBeenCalledWith("/usr/bin/pmset", ["-g", "batt"])
  })

  it("returns unknown when pmset cannot run", async () => {
    const run = vi.fn().mockRejectedValue(new Error("ENOENT"))
    await expect(readBattery("server", { platform: "darwin", run })).resolves.toMatchObject({
      source: "server", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
    })
  })

  it("returns unknown without calling a command for unsupported OSes", async () => {
    const run = vi.fn()
    await expect(readBattery("server", { platform: "freebsd", run })).resolves.toMatchObject({
      source: "server", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0,
    })
    expect(run).not.toHaveBeenCalled()
  })
})
