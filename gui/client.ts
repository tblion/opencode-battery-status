import type { BatterySessionInput, BatteryStatus, ClientBatteryReport } from "../src/rpc"
import type { BatteryReading } from "../src/shared/battery"

export const rpcStatusEvent = "rpc.battery-guard.status"

type ClientReading = ClientBatteryReport["reading"]
type Failure = "inactive" | "unsupported" | "unavailable"
type SourceState = { kind: "reading"; reading: BatteryReading } | { kind: "unknown" | "stale" | Failure }
type BatteryView = { client: SourceState; server?: SourceState }

export function unknownReading(): ClientReading {
  return { source: "client", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0 }
}

function serverReading(value: unknown): BatteryStatus["server"] | undefined {
  if (!value || typeof value !== "object") return
  const reading = (value as Partial<BatteryStatus>).server
  if (!reading || typeof reading !== "object") return
  if (reading.source === "server" && ["battery", "ac", "unknown"].includes(reading.powerSource) &&
    ["charging", "discharging", "full", "unknown"].includes(reading.chargeStatus) &&
    (reading.percent === null || (Number.isFinite(reading.percent) && reading.percent >= 0 && reading.percent <= 100)) &&
    Number.isSafeInteger(reading.observedAt) && reading.observedAt >= 0) return reading
}

export interface BatteryTarget {
  sessionID: string
  get(input: BatterySessionInput): Promise<unknown>
  report(input: ClientBatteryReport): Promise<unknown>
  dispose?(): void
}

export class BatteryClientError extends Error {
  readonly state: Failure

  constructor(state: Failure) {
    super(state)
    this.state = state
  }
}

interface ClientOptions {
  sample: () => Promise<ClientReading>
  now: () => number
  staleMs: number
  changed: () => void
}

interface TargetScope {
  target: BatteryTarget
  fetching: boolean
  dirty: boolean
  reporting: boolean
  invalidation?: ClientReading
  pending?: ClientReading
}

function observed(reading: BatteryReading | undefined): SourceState {
  if (!reading) return { kind: "unknown" }
  if (reading.percent === null && reading.powerSource === "unknown" && reading.chargeStatus === "unknown") {
    // Le serveur marque la péremption sur une lecture neutralisée, jamais sur une mesure exploitable.
    return { kind: reading.source === "server" && reading.observedAt > 0 &&
      reading.detail === "Stale battery observation" ? "stale" : "unknown" }
  }
  return { kind: "reading", reading }
}

function formatSource(source: SourceState): string {
  if (source.kind !== "reading") return source.kind === "unsupported" ? "unsupported host" : source.kind
  const { percent, powerSource, chargeStatus } = source.reading
  const level = percent === null ? "unknown" : `${percent}%`
  const supply = powerSource === "ac" ? "AC" : powerSource === "battery" ? "battery" : "power unknown"
  return `${level} (${supply}${chargeStatus === "unknown" ? "" : `, ${chargeStatus}`})`
}

export function formatBatteryView({ client, server }: BatteryView): string {
  const device = formatSource(client)
  return server ? `Battery client: ${device} · server: ${formatSource(server)}` : `Battery: ${device}`
}

export function formatCompactBatteryView({ client, server }: BatteryView): string {
  const format = (source: SourceState) => {
    if (source.kind !== "reading") {
      return source.kind === "unknown" ? "?" :
        source.kind === "unavailable" ? "err" :
          source.kind === "unsupported" ? "n/a" : source.kind
    }
    const { percent, chargeStatus } = source.reading
    const level = percent === null ? "?" : `${percent}%`
    const direction = chargeStatus === "charging" ? "↑" : chargeStatus === "discharging" ? "↓" : ""
    return `${level}${direction}`
  }
  return server ? `BC ${format(client)} BS ${format(server)}` : `BC ${format(client)}`
}

function readingsAgree(client: SourceState, server: SourceState): boolean {
  if (client.kind !== "reading" || server.kind !== "reading") return false
  const a = client.reading
  const b = server.reading
  return a.observedAt > 0 && b.observedAt > 0 && a.percent === b.percent &&
    a.powerSource === b.powerSource && a.chargeStatus === b.chargeStatus
}

export function createBatteryClient({ sample, now, staleMs, changed }: ClientOptions) {
  let stopped = false
  let sampling = false
  let local = false
  let latest: ClientReading | undefined
  let server: SourceState = { kind: "unknown" }
  let receivedAt = 0
  let probeFailure: Failure | undefined
  let context: TargetScope | undefined

  function current(scope: TargetScope) {
    return !stopped && scope === context
  }

  async function fetch() {
    const scope = context
    if (!scope || stopped) return
    scope.dirty = true
    if (scope.fetching) return
    scope.fetching = true
    try {
      while (current(scope) && scope.dirty) {
        scope.dirty = false
        try {
          const reading = serverReading(await scope.target.get({ sessionID: scope.target.sessionID }))
          if (!current(scope)) return
          if (!reading) throw new BatteryClientError("unsupported")
          server = observed(reading)
          receivedAt = now()
        } catch (error) {
          if (!current(scope)) return
          server = { kind: error instanceof BatteryClientError ? error.state : "unavailable" }
        }
        changed()
      }
    } finally {
      scope.fetching = false
    }
  }

  async function report(reading: ClientReading) {
    const scope = context
    if (!scope || stopped) return
    // Une invalidation ne doit pas disparaître derrière un rapport en vol et une mesure plus récente.
    // On garde au plus une invalidation, puis la dernière mesure qui lui succède.
    if (reading.observedAt === 0) {
      scope.invalidation = reading
      scope.pending = undefined
    } else {
      scope.pending = reading
    }
    if (scope.reporting) return
    scope.reporting = true
    try {
      while (current(scope)) {
        const pending = scope.invalidation ?? scope.pending
        if (!pending) break
        if (scope.invalidation) scope.invalidation = undefined
        else scope.pending = undefined
        try {
          await scope.target.report({ sessionID: scope.target.sessionID, reading: pending })
        } catch {
          // Un échec du rapport ne dit rien sur la mesure du serveur. La revalider indépendamment.
        }
        // Le serveur ne publie pas les rapports client : lire le statut après la tentative.
        if (current(scope)) await fetch()
      }
    } finally {
      scope.reporting = false
    }
  }

  return {
    async select(target: BatteryTarget | undefined, isLocal: boolean, initialServer: "unknown" | Failure = "unknown") {
      if (stopped) return
      context?.target.dispose?.()
      context = target ? { target, fetching: false, dirty: false, reporting: false } : undefined
      local = isLocal
      server = { kind: initialServer }
      changed()
      const read = fetch()
      // Une lecture locale récente est immédiatement disponible pour la nouvelle session.
      if (latest && (latest.observedAt === 0 || now() - latest.observedAt <= staleMs)) await report(latest)
      await read
    },
    fetch,
    async poll() {
      if (stopped) return
      changed()
      if (sampling) return
      sampling = true
      try {
        try {
          latest = await sample()
          probeFailure = undefined
        } catch (error) {
          if (stopped) return
          probeFailure = error instanceof BatteryClientError ? error.state : "unavailable"
          // Une panne de mesure invalide l’ancien relevé pour la politique, tout en restant visible comme panne.
          latest = probeFailure === "unavailable" ? unknownReading() : undefined
        }
        if (stopped) return
        changed()
        // Le prochain sondage local ne dépend pas du temps de réponse du serveur.
        if (latest) void report(latest)
      } finally {
        sampling = false
      }
    },
    expire: () => { if (!stopped) changed() },
    view(): BatteryView {
      const time = now()
      // Le champ RPC client appartient à la session ; seule la sonde identifie cet appareil.
      const client: SourceState = probeFailure ? { kind: probeFailure }
        : latest?.observedAt && time - latest.observedAt > staleMs ? { kind: "stale" } : observed(latest)
      // Ne pas comparer des horloges distantes : seul le délai depuis la dernière validation est local.
      const currentServer: SourceState = server.kind === "reading" && time - receivedAt > staleMs ? { kind: "stale" } : server
      return local && readingsAgree(client, currentServer) ? { client } : { client, server: currentServer }
    },
    stop() {
      stopped = true
      context?.target.dispose?.()
      context = undefined
    },
  }
}
