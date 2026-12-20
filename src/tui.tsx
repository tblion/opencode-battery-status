import { Plugin } from "@opencode/plugin/tui"
import { jsx } from "@opentui/solid/jsx-runtime"
import { createEffect, createRoot, createSignal } from "solid-js"
import { createBatteryClient, formatCompactBatteryView, rpcStatusEvent } from "../gui/client"
import { readBattery } from "./platform"
import { BatteryGuardRpc } from "./rpc"
import { parseConfig } from "./shared/config"

export default Plugin.define({
  id: BatteryGuardRpc.id,
  setup(context) {
    const { refreshSeconds, staleAfterSeconds } = parseConfig(context.options)
    const [label, setLabel] = createSignal("")
    const battery = createBatteryClient({
      sample: async () => ({ ...await readBattery("client"), source: "client" }),
      now: Date.now,
      staleMs: staleAfterSeconds * 1000,
      changed: () => setLabel(formatCompactBatteryView(battery.view())),
    })
    let activeClient: typeof context.client | undefined
    let activeKey: string | undefined

    function sync(force = false) {
      const route = context.ui.router.current()
      const sessionID = route.type === "session" ? route.sessionID : undefined
      const client = context.client
      const location = (sessionID && context.data.session.get(sessionID)?.location) ||
        context.location || context.data.location.default()
      const key = JSON.stringify([sessionID, location])
      if (!force && activeKey === key && activeClient === client) return
      activeKey = key
      activeClient = client
      // Le contexte fournit un dossier, pas une preuve que le serveur tourne sur cette machine.
      const rpc = sessionID ? client.rpc(BatteryGuardRpc) : undefined
      const lifetime = new AbortController()
      const options = () => ({ location, signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]) })
      void battery.select(sessionID && rpc ? {
        sessionID,
        get: (input) => rpc.getStatus(input, options()),
        report: (input) => rpc.reportClient(input, options()),
        dispose: () => lifetime.abort(),
      } : undefined, false)
    }

    // Le flux partagé du TUI gère la reconnexion ; le signal ne transporte aucun relevé.
    const stopEvents = context.data.listen(({ details }) => {
      if (details.type === rpcStatusEvent) {
        sync()
        void battery.fetch()
      }
    })
    const stopReconnect = context.data.on("server.connected", () => sync(true))
    const stopRoute = createRoot((dispose) => {
      createEffect(() => sync())
      return dispose
    })
    sync()

    const render = () => jsx("text", {
      fg: context.theme.text.base,
      get children() { return label() },
    })
    const stopHome = context.ui.slot({ append: "home.footer.status", render })
    const stopSession = context.ui.slot({ append: "prompt.footer.status", render })
    void battery.poll()
    const sampleTimer = setInterval(() => { sync(); void battery.poll() }, refreshSeconds * 1000)
    const freshnessTimer = setInterval(battery.expire, Math.min(refreshSeconds, staleAfterSeconds) * 1000)
    sampleTimer.unref()
    freshnessTimer.unref()
    return () => {
      battery.stop()
      clearInterval(sampleTimer)
      clearInterval(freshnessTimer)
      stopRoute()
      stopEvents()
      stopReconnect()
      stopHome()
      stopSession()
    }
  },
})
