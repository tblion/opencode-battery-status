import type { BatteryStatus, ClientBatteryReport } from "../rpc"
import type { BatteryReading } from "../shared/battery"
import type { BatteryGuardConfig } from "../shared/config"

type Reading<Source extends BatteryReading["source"]> = BatteryReading & { source: Source }
type ClientEntry = { reading: Reading<"client">; receivedAt: number; latestObservedAt: number }

const maxClientClockLeadMs = 60_000

function unknown<Source extends BatteryReading["source"]>(source: Source, detail: string, observedAt = 0): Reading<Source> {
  return { source, powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt, detail }
}

function validReading<Source extends BatteryReading["source"]>(
  reading: BatteryReading,
  source: Source,
): reading is Reading<Source> {
  return reading.source === source &&
    ["battery", "ac", "unknown"].includes(reading.powerSource) &&
    ["charging", "discharging", "full", "unknown"].includes(reading.chargeStatus) &&
    (reading.percent === null || (Number.isFinite(reading.percent) && reading.percent >= 0 && reading.percent <= 100)) &&
    Number.isSafeInteger(reading.observedAt) && reading.observedAt >= 0 &&
    (reading.observedAt !== 0 ||
      (reading.powerSource === "unknown" && reading.chargeStatus === "unknown" && reading.percent === null))
}

export function createBatteryState({ staleAfterSeconds }: Pick<BatteryGuardConfig, "staleAfterSeconds">, now = Date.now) {
  // Le serveur est commun ; les lectures client restent cloisonnées par session et par rôle.
  const clients = new Map<string, ClientEntry>()
  const staleMs = staleAfterSeconds * 1_000
  let server: Reading<"server"> | undefined

  function normalize<Source extends BatteryReading["source"]>(
    source: Source,
    reading: BatteryReading,
    latestAllowed: number,
  ): Reading<Source> {
    return validReading(reading, source) && reading.observedAt <= latestAllowed
      ? { ...reading }
      : unknown(source, "Invalid battery observation")
  }

  function current<Source extends BatteryReading["source"]>(
    source: Source,
    reading: Reading<Source> | undefined,
    time: number,
    freshnessAt = reading?.observedAt ?? 0,
  ): Reading<Source> {
    if (!reading) return unknown(source, "No battery observation")
    if (freshnessAt > time) return unknown(source, "Invalid battery observation")
    if (freshnessAt !== 0 && time - freshnessAt > staleMs) {
      return unknown(source, "Stale battery observation", reading.observedAt)
    }
    return { ...reading }
  }

  return {
    reportClient({ sessionID, reading }: ClientBatteryReport): void {
      const receivedAt = now()
      const latestObservedAt = clients.get(sessionID)?.latestObservedAt ?? 0
      // Comparer avant la normalisation, qui peut supprimer la date d’un rapport invalide.
      if (Number.isSafeInteger(reading.observedAt) && reading.observedAt > 0 && reading.observedAt <= latestObservedAt) return
      const next = normalize("client", reading, receivedAt + maxClientClockLeadMs)
      // Sans date fiable, signaler « inconnu » sans avancer ni effacer le repère d’ordre.
      clients.set(sessionID, {
        reading: next,
        receivedAt,
        latestObservedAt: Math.max(latestObservedAt, next.observedAt),
      })
    },
    pruneClients(): void {
      const time = now()
      for (const [sessionID, { receivedAt, latestObservedAt }] of clients) {
        // Conserver le repère jusqu’à ce que tout rapport antérieur soit forcément périmé.
        if (time - Math.max(receivedAt, latestObservedAt) > staleMs) clients.delete(sessionID)
      }
    },
    clearClients(): void {
      clients.clear()
    },
    updateServer(reading: BatteryReading): void {
      server = normalize("server", reading, now())
    },
    async combinedStatus(sessionID: string): Promise<BatteryStatus> {
      const time = now()
      const client = clients.get(sessionID)
      // Une horloge client en avance ne prolonge jamais la fraîcheur au-delà de la réception.
      const freshnessAt = client && Math.min(client.reading.observedAt, client.receivedAt)
      return { client: current("client", client?.reading, time, freshnessAt), server: current("server", server, time) }
    },
  }
}
