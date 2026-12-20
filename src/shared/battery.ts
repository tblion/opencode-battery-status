export interface BatteryReading {
  source: "client" | "server"
  powerSource: "battery" | "ac" | "unknown"
  chargeStatus: "charging" | "discharging" | "full" | "unknown"
  percent: number | null
  /** Heure Unix en millisecondes ; 0 signifie qu’aucune observation n’a encore été obtenue. */
  observedAt: number
  detail?: string
}
