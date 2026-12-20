import { Plugin } from "@opencode/plugin"
import { readBattery } from "../platform"
import { BatteryGuardRpc, type BatterySessionInput, type BatteryStatusEvent, type ClientBatteryReport } from "../rpc"
import type { BatteryReading } from "../shared/battery"
import { parseConfig } from "../shared/config"
import { evaluateBatteryPolicy, matchesCommandResources } from "../shared/policy"
import { createBatteryState } from "./state"

const id = BatteryGuardRpc.id
const probeTimeoutMs = 10_000
const statusSignal: BatteryStatusEvent = {}
type ProbeListener = (reading: BatteryReading) => void
type PhysicalProbe = { listeners: Set<ProbeListener> }
// Le module partage cette borne entre ses instances, même après un déchargement.
let physicalProbe: PhysicalProbe | undefined

function unavailable(detail: string): BatteryReading {
  return { source: "server", powerSource: "unknown", chargeStatus: "unknown", percent: null, observedAt: 0, detail }
}

function startPhysicalProbe(probe: PhysicalProbe) {
  physicalProbe = probe
  const finish = (reading: BatteryReading) => {
    // L’E/S peut survivre au timeout ou à la fermeture ; seule sa fin libère la borne.
    physicalProbe = undefined
    for (const receive of probe.listeners) receive(reading)
  }
  void readBattery("server").then(finish, () => finish(unavailable("Battery probe unavailable")))
}

function describeReading({ source, powerSource, chargeStatus, percent, observedAt }: BatteryReading): string {
  return `${source}: power=${powerSource}, charge=${chargeStatus}, level=${percent === null ? "unknown" : `${percent}%`}, ` +
    `observedAt=${observedAt === 0 ? "none" : `${observedAt} (Unix ms)`}`
}

function isInternalApiFetch(resources: readonly string[], metadata?: Record<string, unknown>): boolean {
  // OpenCode 2.6.4 joint la méthode et l’URL au fetch interne, pas aux commandes ShellTool.
  const { method, url } = metadata ?? {}
  if (resources.length !== 1 || typeof method !== "string" || typeof url !== "string" ||
    !url.startsWith("opencode:///")) return false
  const target = URL.parse(url)
  return target !== null && target.pathname.startsWith("/api/") &&
    resources[0] === `opencode api ${method.toLowerCase()} ${target.pathname}${target.search}`
}

export default Plugin.define({
  id,
  async setup(ctx) {
    const config = parseConfig(ctx.options)
    const state = createBatteryState(config)
    const refreshMs = config.refreshSeconds * 1_000
    const registrations: { dispose: () => Promise<void> }[] = []
    let rpc: Awaited<ReturnType<typeof ctx.rpc.register<typeof BatteryGuardRpc>>> | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    let activeSample: {
      probe: PhysicalProbe
      receive: ProbeListener
      deadline: ReturnType<typeof setTimeout>
    } | undefined
    let lastProbe: PhysicalProbe | undefined
    let stopped = false

    async function publish() {
      if (stopped || !rpc) return
      try {
        // Le bus est diffusé à toutes les locations : aucun identifiant ou relevé n’y circule.
        await rpc.events.emit("status", statusSignal)
      } catch {
        // Une notification indisponible ne doit pas faire échouer le rapport ni la sonde.
      }
    }

    function detachSample() {
      if (!activeSample) return
      clearTimeout(activeSample.deadline)
      activeSample.probe.listeners.delete(activeSample.receive)
      activeSample = undefined
    }

    function sampleServer() {
      if (stopped || activeSample) return
      const inFlight = physicalProbe
      if (inFlight && inFlight === lastProbe) {
        // Après l’échéance locale, signaler le cache sans se réabonner à une sonde déjà expirée.
        void publish()
        return
      }

      // Une seule E/S, mais chaque instance alimente son cache avec sa propre échéance.
      const probe = inFlight ?? { listeners: new Set<ProbeListener>() }
      const receive = (reading: BatteryReading) => {
        if (stopped || activeSample?.probe !== probe) return
        detachSample()
        state.updateServer(reading)
        void publish()
      }
      const deadline = setTimeout(() => receive(unavailable("Battery probe timed out")), probeTimeoutMs)
      deadline.unref()
      probe.listeners.add(receive)
      activeSample = { probe, receive, deadline }
      lastProbe = probe
      if (!inFlight) startPhysicalProbe(probe)
    }

    const cleanup = async () => {
      if (stopped) return
      stopped = true
      if (timer !== undefined) clearInterval(timer)
      detachSample()
      state.clearClients()
      await Promise.allSettled(registrations.map(async (registration) => registration.dispose()))
    }

    const injectStatus: Parameters<typeof ctx.session.hook<"context">>[1] = async (draft) => {
      if (stopped) return
      const { client, server } = await state.combinedStatus(draft.sessionID)
      if (stopped) return
      // Le détail libre transmis par le client n’entre jamais dans les instructions de l’agent.
      const part = {
        type: "text" as const,
        text: `Battery Guard status:\n${describeReading(client)}\n${describeReading(server)}`,
        metadata: { batteryGuard: id },
      }
      const index = draft.system.findIndex((entry) => entry.metadata?.batteryGuard === id)
      if (index === -1) draft.system.push(part)
      else draft.system[index] = part
    }

    const evaluatePermission: Parameters<typeof ctx.permission.hook<"evaluate">>[1] = async (draft) => {
      if (stopped || config.confirmation === "off" || draft.effect === "deny" || draft.action !== "shell") return
      if (isInternalApiFetch(draft.resources, draft.metadata)) return
      if (!matchesCommandResources(draft.resources, config.commandPatterns)) return
      const status = await state.combinedStatus(draft.sessionID)
      if (stopped) return
      const decision = evaluateBatteryPolicy(status, config)
      if (!decision || (decision.effect === "ask" && draft.effect !== "allow")) return
      draft.effect = decision.effect
      const reason = decision.effect === "deny" ? "Command denied" : "Confirmation required"
      draft.message = `Battery Guard: ${reason} — ${decision.reasons.join("; ")}.`
    }

    try {
      // La frontière de confiance est le RPC du serveur OpenCode, pas l’identifiant fourni par le client.
      rpc = await ctx.rpc.register(BatteryGuardRpc, {
        reportClient: async (input) => {
          // Le SDK valide le schéma JSON avant l’appel, mais expose le type TypeScript « unknown ».
          if (!stopped) state.reportClient(input as ClientBatteryReport)
          return {}
        },
        getStatus: async (input) => state.combinedStatus((input as BatterySessionInput).sessionID),
      })
      registrations.push(rpc)
      registrations.push(await ctx.session.hook("context", injectStatus))
      registrations.push(await ctx.session.hook("generate", injectStatus))
      registrations.push(await ctx.session.hook("compaction", injectStatus))
      registrations.push(await ctx.permission.hook("evaluate", evaluatePermission))
      sampleServer()
      timer = setInterval(() => {
        state.pruneClients()
        sampleServer()
      }, refreshMs)
      timer.unref()
      return cleanup
    } catch (error) {
      await cleanup()
      throw error
    }
  },
})
