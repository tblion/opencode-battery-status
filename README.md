# Battery Guard for OpenCode

**English** | [Français](README.fr.md)

Battery Guard displays the battery level, power source, and charging state of both the client machine and the OpenCode server. It adds these readings to the agent context and can require confirmation before selected build commands. Readings are periodic, not instantaneous: the default refresh interval is 60 seconds.

## Requirements and compatibility

- **OpenCode 2.6.4** is the target version for the server, terminal UI (TUI), and Desktop. Desktop must support the **experimental GUI contract `1.22`**; other versions and the browser are not generally validated.
- OpenCode installs the package from **npm** when its name appears in the configuration; a separate `npm install` is not required. To check or modify the sources, use **Node.js 26.4 or newer** and npm. Development OpenTUI/Solid dependencies are pinned; OpenTUI `0.9.18` declares Node ≥ 26.4 or Bun ≥ 1.3.14. CI uses Node 26.4; OpenCode provides its own runtime.
- The package exposes `.` (server), `./rpc` (typed contract), `./tui` (terminal), and `./gui-experimental` (`gui/plugin.toml`). Desktop runtime code, including `gui/client.ts`, stays within `gui/`: the Desktop sandbox cannot import runtime modules from outside that directory.

| Target system | Server and TUI | Desktop client |
|---|---|---|
| macOS | `/usr/bin/pmset -g batt` | `pmset`, through the `Process` service |
| Windows | PowerShell and `GetSystemPowerStatus` | PowerShell and `GetSystemPowerStatus`, through `Process` |
| Linux | sysfs (`/sys/class/power_supply`), then UPower when needed | sysfs only, through `Process`; no UPower fallback |

A machine without a battery, a container, a VM, or an inaccessible probe may return unknown or unavailable readings. The test matrix uses simulated data, not physical hardware. Earlier real-world checks cover one Mac: the TUI and initial Desktop approval dialog on 2.6.4, with separate API calls through a 2.6.6 CLI. Desktop approval could not be established, and the display after activation was not verified. See the [historical validation report](docs/validation.md).

## Install from npm

[`opencode-battery-guard`](https://www.npmjs.com/package/opencode-battery-guard) is available on npm.

In your **global** `opencode.json(c)` (by default `~/.config/opencode/opencode.json(c)`) or **project** configuration (`opencode.json(c)` or `.opencode/opencode.json(c)`), add the package name to the existing `plugins` array without replacing other entries:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-battery-guard"]
}
```

Defaults apply: refresh every 60 seconds, require confirmation when running on battery at or below 100%, and ask when a required reading is unknown. To customize the [options](#options), replace the string entry with this object:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-battery-guard",
      "options": {
        "refreshSeconds": 60,
        "thresholdPercent": 100
      }
    }
  ]
}
```

OpenCode automatically reloads watched configuration files; use `/reload` if needed. The first installation requires access to the npm registry. In the TUI, look for the status in the home or prompt footer. In Desktop, first select the application's local server and open the relevant project when using project configuration. Open **Settings > Extensions > Plugins**, find **Battery Guard**, and review its origin and capabilities before approving it. Its display is intended for the right side of the window.

### Versions, updates, and removal

- `"opencode-battery-guard"` keeps the initially installed version. `opencode plugin check` reports updates; `opencode plugin update opencode-battery-guard` updates a global entry managed by the CLI.
- `"opencode-battery-guard@0.1.0"` pins an exact version. For a pinned project configuration, update the version explicitly in that file.
- `"opencode-battery-guard@latest"` automatically follows new releases. Check OpenCode compatibility before adopting a new release.
- To uninstall, remove the entry from every applicable configuration. For a global entry, use `opencode plugin remove opencode-battery-guard`. Desktop may request approval again after an update; its disable switch turns off only the Desktop UI, not the server hooks.

### Test an archive before publishing

From the sources, `npm pack` creates `opencode-battery-guard-0.1.0.tgz`. Install it into an isolated prefix with `npm install --prefix ./battery-guard-preview --ignore-scripts --no-audit --no-fund /path/to/opencode-battery-guard-0.1.0.tgz`. In a test OpenCode profile, configure the **installed directory**, for example `"./battery-guard-preview/node_modules/opencode-battery-guard"`, relative to the configuration file. Do not put this prefix in an automatically discovered `.opencode/plugins/` directory.

## Client and server, local or remote

- Install the server part on **the machine running OpenCode Server**, using the configuration applicable there. Server readings describe that machine, even if the TUI or Desktop runs elsewhere.
- For a remote server, also make the package available on the client: local paths are not transferable between machines. If the TUI cannot resolve the package announced by the server, add `"plugins": ["opencode-battery-guard"]` to the local `cli.json`, or use the object form with the desired client refresh options. In Desktop, configure and approve the plugin locally before selecting the remote connection.
- The TUI 2.6.4 SDK does not prove that the server runs on the same machine: `client` and `server` remain separate. If the host replaces its client object during reconnection without reloading the plugin, the plugin cannot retarget it; reload the plugin or reopen the TUI.
- Desktop combines the readings into one line only when the host confirms `ServerInfo.isLocal === true` and both readings are available, fresh, and consistent. Without an active session, do not rely on a server reading fetched through RPC. Unknown, stale, or unavailable data does not mean that the machine is on AC power.

### Desktop permissions

The manifest requests exactly `process`, to run local probes, and `server-rpc`, to call `getStatus` and `reportClient` on the connected server. If the plugin is rejected or disabled **before** initialization, it cannot display an error in its slot: check **Settings > Extensions > Plugins**. If initialization starts but a capability or RPC is missing, the status may show `inactive` or `unsupported`.

Approving these capabilities is your decision. Before enabling the plugin, verify the package's origin and read the [Privacy](#privacy) section about data sent to the model provider.

## Options

Put these fields inside `options`. Unknown keys are rejected by the server. The interfaces use `refreshSeconds` and `staleAfterSeconds`; the other rules are enforced server-side.

| Option | Type / values | Default | Effect |
|---|---|---|---|
| `refreshSeconds` | Integer from 1 to 2,147,483 | `60` | Sampling interval in seconds. |
| `thresholdPercent` | Finite number from 0 to 100 | `100` | On battery power, a reading at or below this threshold may trigger a request. An unplugged machine at 100% is still on battery. Percentage alone never triggers a request on AC power. |
| `commandPatterns` | Array of nonblank strings; `[]` is allowed | List below | Fully replaces the shell pattern list. `[]` disables command filtering. |
| `confirmation` | `"either"`, `"client"`, `"server"`, `"both"`, `"off"` | `"either"` | Watches either source, the client only, the server only, both together, or disables this check. With `"both"`, both must reach the threshold; `unknownPolicy` still applies to every required source. |
| `unknownPolicy` | `"ask"`, `"allow"`, `"deny"` | `"ask"` | Asks, ignores, or denies when a required source is unknown or stale. `"allow"` grants no native permission and does not ignore the other source. |
| `staleAfterSeconds` | Strictly positive safe integer | `180` | Reading freshness window in seconds. |

Default patterns:

```json
[
  "*npm run build*", "*pnpm run build*", "*pnpm build*", "*yarn build*",
  "*cargo build*", "*cargo check*", "*dotnet build*", "*dotnet publish*",
  "make*", "* make*", "gmake*", "* gmake*"
]
```

The filter handles only the `shell` action. `*` matches zero or more characters and `?` matches one character, case-insensitively. OpenCode supplies **complete command resources**, sometimes as segments of a compound line. Each resource is matched separately; the plugin cannot reconstruct the raw line. For example, the exact pattern `echo ready && npm run build` does not match the resources `echo ready` and `npm run build`, but `*npm run build*` matches the second segment. Internal `opencode:` fetches identified through structured metadata are excluded. A native denial is preserved; Battery Guard never turns a request or denial into an authorization.

## Privacy

Battery Guard sends no telemetry and does not broadcast readings on the event bus. The `rpc.battery-guard.status` signal carries `{}`; clients fetch the state again through `getStatus`. The client submits its reading to the server for the active session. There is no per-client ACL in this plugin: any client with RPC access can request the state associated with a `sessionID` or submit a reading for that identifier. Do not share server RPC access with untrusted clients.

**The active model provider receives the data included in the agent context**: battery level, power source, charging state, and timestamp for both client and server. This also applies to hosted providers. Do not enable the server part if this disclosure is unacceptable to you. `confirmation: "off"` disables command checking, **not** context injection.

## Development

```sh
npm ci
npm test -- --run
npm run typecheck
npm run typecheck:gui
npm pack --dry-run
```

The GUI typecheck inherits the experimental SDK configuration. CI on macOS, Windows, and Linux runs offline tests and both typechecks, not the actual applications.

## License and attribution

Copyright (C) 2026 Thomas Blion.

Battery Guard is free software under the **GNU GPL version 3 only** (`GPL-3.0-only`). The full text is in [LICENSE](LICENSE); the npm package includes the runtime TypeScript sources.

You may use, modify, and redistribute the plugin under this license, including selling compliant copies. Redistributions must retain the copyright notices, license, and warranty disclaimers; redistributed modified versions must identify their changes and comply with the GPL source requirements.

This software is provided without warranty, as set out in the license. Third-party dependencies retain their respective licenses.
