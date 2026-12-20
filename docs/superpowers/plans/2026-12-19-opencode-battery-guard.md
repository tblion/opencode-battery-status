# OpenCode Battery Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a documented, distributable OpenCode plugin that reports client and server battery state, warns the agent, and asks permission for configured shell commands across macOS, Windows, Linux, Desktop, and TUI.

**Architecture:** A single package provides a V2 server plugin, typed RPC contract, TUI extension, and experimental Desktop GUI extension. Shared TypeScript modules normalize platform readings and policy; the client half reports its state through RPC, while the server independently measures its own host and supplies combined state to the agent and permission hook. Desktop and TUI render their respective local/remote readings.

**Tech Stack:** TypeScript, Node.js built-ins, `@opencode/plugin`, `@opencode/plugin/tui`, OpenCode experimental Desktop GUI API, npm package name `opencode-battery-guard`, Vitest (pure logic and adapter tests), GitHub Actions OS matrix.

**Spec:** `docs/superpowers/specs/2026-12-19-battery-guard-design.md`

## Global Constraints

- Support macOS, Windows, and Linux; report unsupported or unavailable readings as unknown.
- Support OpenCode Desktop and TUI as well as local and remote servers.
- In remote mode, keep client and server readings distinct and deliver both to the agent.
- Default refresh interval is one minute; users can configure it.
- Default confirmation policy asks for configured commands when either client or server is on battery and at or below 100%.
- Never infer that unknown or stale battery state is safe; use the configured unknown-state policy.
- Distinguish power source (`battery`, `ac`, `unknown`) from charge status; a full but unplugged machine is still on battery.
- Default refresh is 60 seconds; default unknown-state policy is `ask`; default command patterns cover npm/pnpm/yarn build, cargo build/check, dotnet build/publish, and make.
- No telemetry. The user explicitly authorizes readings included in agent context to be sent to the configured provider for the active model, including an external provider. This does not authorize broadcasting readings or session identifiers on the RPC event bus.
- The connected OpenCode server and its RPC access are the trust boundary. Plugin RPC 2.6.4 does not provide authenticated caller identity or a per-client session ACL; any caller with access can supply a `sessionID` to read or report. Do not share server RPC access with untrusted clients.
- Build and verify a local distributable package; do not publish to a public registry.

## Review Focus

- Stale/disconnected client state must not be mistaken for a fresh battery reading; test expiration and the configured unknown policy in Task 3.
- Server-side shell commands must be checked before execution; test policy matching and hook effects in Task 4.
- Desktop's experimental API and capability-gated server RPC must fail visibly and safely when unavailable; test the adapter boundary in Task 5 and document supported host versions in Task 6.
- Windows/Linux systems without a conventional battery must return unknown rather than crash; test absent-device responses in Task 2.
- Test per-session storage and report ordering separately from RPC access; no readings or session identifiers may appear in broadcast payloads.

---

### Task 1: Package scaffold and shared contracts

**Files:**
- Create: `package.json`
- Create: `package-lock.json`
- Create: `tsconfig.json`
- Create: `src/shared/battery.ts`
- Create: `src/shared/config.ts`
- Create: `src/rpc.ts`
- Create: `vitest.config.ts`
- Create: `tests/shared/config.test.ts`

**Interfaces:**
- `BatteryReading`: `{ source: "client" | "server"; powerSource: "battery" | "ac" | "unknown"; chargeStatus: "charging" | "discharging" | "full" | "unknown"; percent: number | null; observedAt: number; detail?: string }`.
- `BatteryGuardConfig`: `{ refreshSeconds: number; thresholdPercent: number; commandPatterns: string[]; confirmation: "either" | "client" | "server" | "both" | "off"; unknownPolicy: "ask" | "allow" | "deny"; staleAfterSeconds: number }`.
- RPC ID `battery-guard`, with `reportClient({ sessionID, reading })`, `getStatus({ sessionID })` returning `{ client, server }`, and a generic `status` broadcast with empty data (`{}`). Use JSON-schema input/output and event schemas; reject malformed percentages, power sources, or charge statuses.
- Defaults: `refreshSeconds: 60`, `thresholdPercent: 100`, `confirmation: "either"`, `unknownPolicy: "ask"`, `staleAfterSeconds: 180`; command patterns are `*npm run build*`, `*pnpm run build*`, `*pnpm build*`, `*yarn build*`, `*cargo build*`, `*cargo check*`, `*dotnet build*`, `*dotnet publish*`, `make*`, `* make*`, `gmake*`, and `* gmake*`.

- [ ] **Step 1: Set up the minimal npm/Vitest/TypeScript harness and write failing tests** for default config, valid overrides, invalid values, and RPC reading schema boundary. Install dependencies and generate `package-lock.json`; do not implement shared contracts before the red run.
- [ ] **Step 2: Run** `npm test -- --run tests/shared/config.test.ts`; expected test failures because the shared config/RPC implementation is not present yet.
- [ ] **Step 3: Create package metadata, TypeScript/Vitest setup, shared types/config validation, and RPC contract.** Pin the SDK peers/dependencies to the minimum version verified against the installed OpenCode 2.6.4 host and current documented contract; do not use `latest` as an unbounded release dependency.
- [ ] **Step 4: Run** `npm test -- --run tests/shared/config.test.ts`; expected PASS.

### Task 2: Cross-platform battery detection

**Files:**
- Create: `src/platform/index.ts`
- Create: `src/platform/macos.ts`
- Create: `src/platform/windows.ts`
- Create: `src/platform/linux.ts`
- Modify: `src/shared/battery.ts` to document the timestamp convention
- Create: `tests/platform/macos.test.ts`
- Create: `tests/platform/windows.test.ts`
- Create: `tests/platform/linux.test.ts`

**Interfaces:**
- Consumes: `BatteryReading` from Task 1.
- Produces: `readBattery(source: "client" | "server"): Promise<BatteryReading>`; internal parsers accept raw OS output and injected filesystem/process adapters for deterministic tests.
- `observedAt` is Unix epoch milliseconds; `0` is reserved for “no observation has been obtained yet.”

- [ ] **Step 1: Write failing parser tests** for normal charging/discharging readings, malformed output, no battery device, and unavailable commands across all three platform adapters.
- [ ] **Step 2: Run** `npm test -- --run tests/platform`; expected failures because platform readers do not exist yet.
- [ ] **Step 3: Implement platform adapters** using Node built-ins and narrowly scoped OS commands/files (macOS power status, Windows power status API/PowerShell fallback, Linux power-supply sysfs with supported command fallback). Bound process execution time; never reject the entire plugin load for unsupported hardware.
- [ ] **Step 4: Run** `npm test -- --run tests/platform`; expected PASS.
- [ ] **Step 5: Run live macOS probe** on the host and verify a valid percentage/status or explicit `unknown`; record the exact output in the validation report. Windows/Linux live probes remain unverified locally unless an OS runner is available.

### Task 3: Server state, client relay, and agent context

**Files:**
- Create: `src/server/index.ts`
- Create: `src/server/state.ts`
- Create: `tests/server/state.test.ts`
- Update: `src/rpc.ts`, `tests/shared/config.test.ts` (generic RPC event contract)

**Interfaces:**
- Consumes: Task 1 RPC/types/config and Task 2 `readBattery`.
- Produces: session-scoped client state store with expiration; `combinedStatus(sessionID): Promise<{ client: BatteryReading; server: BatteryReading }>` returns explicit unknown readings when missing/stale. Storage is keyed by `sessionID` and source, not by authenticated caller identity. Keep a separate ordering watermark; accept a client clock lead up to 60 seconds and never start freshness later than first receipt.

- [ ] **Step 1: Write failing tests** for local single-host status, distinct remote client/server state, stale client and stale server expiration, unknown readings, and isolation between session IDs.
- [ ] **Step 2: Run** `npm test -- --run tests/server/state.test.ts`; expected failures because the state store does not exist yet.
- [ ] **Step 3: Implement the V2 server plugin** to register RPC, accept client updates with `sessionID`, and sample server battery at the configured interval with a 10-second server-side deadline. Read the cache without waiting for the probe. Emit only an empty refresh signal after scheduled samples independently of session reads/reports and without a subscription lease. Inject current source-labelled readings into `context`, `generate`, and `compaction` (not `title`). Clean up timers and RPC/hook registrations on unload.
- [ ] **Step 4: Run** `npm test -- --run tests/server/state.test.ts`; expected PASS.

### Task 4: Command confirmation policy

**Files:**
- Create: `src/shared/policy.ts`
- Modify: `src/server/index.ts`
- Create: `tests/shared/policy.test.ts`
- Create: `tests/server/permission.test.ts`

**Interfaces:**
- `matchesCommand(commandResource: string, patterns: readonly string[]): boolean` applies case-insensitive `*`/`?` glob matching over one complete command resource as supplied by OpenCode. `matchesCommandResources(resources: readonly string[], patterns: readonly string[]): boolean` matches if any resource matches independently; it never reconstructs the raw composed line. For example, `echo ready && npm run build` does not match the two parsed resources `echo ready` and `npm run build`, while `*npm run build*` matches the second.
- `requiresConfirmation(commandResource: string, status: { client: BatteryReading; server: BatteryReading }, config: BatteryGuardConfig): boolean`; a machine triggers when `powerSource === "battery"` and `percent <= thresholdPercent`.

- [ ] **Step 1: Write failing tests** for matched/unmatched command resources, composed-line segmentation, internal `opencode:` fetch exclusion, threshold boundary, each source selector, unknown policy, and `off`.
- [ ] **Step 2: Run** `npm test -- --run tests/shared/policy.test.ts tests/server/permission.test.ts`; expected failures.
- [ ] **Step 3: Implement pure policy evaluation** and register `ctx.permission.hook("evaluate")` for the native `shell` action. Exclude internal `opencode:` fetch by its host-supplied method/URL metadata and corresponding resource, not by the resource prefix alone. For matching commands, change eligible `allow` effects to `ask` (never override `deny`); set a clear message identifying which host is on battery or unknown. Keep unrelated actions/commands unchanged.
- [ ] **Step 4: Run** `npm test -- --run tests/shared/policy.test.ts tests/server/permission.test.ts`; expected PASS.

### Task 5: Client and interface integrations

**Files:**
- Create: `src/tui.tsx`
- Create: `gui/plugin.toml`
- Create: `gui/init.ts`
- Create: `gui/client.ts` (boucle client portable dans le dossier chargé par le sandbox Desktop)
- Create: `tests/client/status.test.ts`

**Interfaces:**
- Consumes: Task 1 RPC/types/config, Task 2 local reader, Task 3 status endpoint/event.
- Produces: Client reporting loop with cleanup; TUI `home.footer.status` contribution and Desktop `window.right` slot showing client/server labels and unknown/stale state distinctly. Determine from the live OpenCode location/server metadata whether the connection is local or remote; collapse to one label only when the host is known to be local, otherwise preserve separate readings.
- On the empty `status` signal, explicitly fetch `getStatus({ sessionID })` on the connected server for the active session; do not read measurements from events. Fetch also on initial load and after switching the active session/server. No periodic lease renewal RPC is required to receive ticks.

- [ ] **Step 1: Write failing tests** for client report payload, remote status updates, and rendering states (both known, client unknown, server unknown, stale).
- [ ] **Step 2: Run** `npm test -- --run tests/client/status.test.ts`; expected failures.
- [ ] **Step 3: Implement TUI integration** using `@opencode/plugin/tui`, local battery reading, typed RPC reporting, status event subscription, and the `home.footer.status` slot.
- [ ] **Step 4: Implement Desktop GUI integration** using the experimental GUI plugin contract with the required `server-rpc` and `process` capabilities, `window.right` status, local sampling, and RPC updates. The sandbox only loads runtime modules inside `gui/`. Show unsupported/inactive if setup can run; if the host rejects or disables the plugin before setup, consult its plugin settings instead.
- [ ] **Step 5: Run** `npm test -- --run tests/client/status.test.ts`; expected PASS. Run typecheck for server, TUI, and GUI entrypoints.

### Task 6: Distribution, documentation, and local install validation

**Files:**
- Create: `.gitignore`
- Create: `LICENSE` (private distribution notice)
- Create: `README.md`
- Create: `.github/workflows/ci.yml`
- Create: `tests/package.test.ts`
- Modify: `package.json`, `package-lock.json`
- Create: `gui/tsconfig.json`
- Create: `docs/validation.md`

**Interfaces:**
- Consumes: completed package and integrations from Tasks 1–5.
- Produces: npm-compatible package whose `exports` exposes the server, `./rpc`, `./tui`, and `./gui-experimental`; installation docs for global/project config and Desktop/TUI; OS support and limitations table.

- [x] **Step 1: Write failing package checks** for expected exports, included docs, and exclusions of test/build-only files.
- [x] **Step 2: Run** `npm test -- --run tests/package.test.ts`; expected failure because package distribution metadata/docs do not exist yet.
- [x] **Step 3: Implement package scripts and metadata** with `private: true` to prevent accidental public publication, `.gitignore` entries for `node_modules/`, build output, and local validation artifacts, and a French README covering requirements, configuration fields/defaults, permissions/capabilities, Desktop experimental caveat, local/remote behavior, archive installation, uninstall/update, and OS detection limitations. Disclose that battery readings in agent context are sent to the configured provider for the active model, including external providers, and explain the connected server's RPC trust boundary and absence of a caller/session ACL. Add Windows/macOS/Linux CI matrix for pure tests and typechecks.
  - The README must explain that each complete command resource from OpenCode is matched independently, that the original composed line cannot be reconstructed, and that exact compound-line patterns may not match. Give a segment pattern example (`*npm run build*` for `echo ready && npm run build`).
- [x] **Step 4: Run focused final checks**: `npm test -- --run`, `npm run typecheck`, `npm run typecheck:gui`, `npm pack --dry-run`; expected exit status 0 and archive file list includes required runtime/doc files only.
- [ ] **Step 5: Create and install a local archive without public publishing** using `npm pack`, install the resulting `.tgz` into a temporary local prefix, configure the user’s OpenCode TUI/Desktop to load that installed package, verify visible status and agent context on this Mac, trigger a harmless configured shell command to verify the permission prompt, and restore any temporary configuration changes from backups. Record exact commands, exit codes, and observations in `docs/validation.md`.
  - Partial: the local TUI indicator, context injection, safe shell confirmation and server RPC were exercised. The initial Desktop prompt was captured, but a later log recorded `enabled=true` and `trusted` without identifying who or what acted. The temporary profile disappeared at restart; manual user approval and post-approval Desktop behavior remain unverified. See `docs/validation.md` to restart the isolated test without approving on the user’s behalf.
- [x] **Step 6: Verify the final package again** with `npm pack --dry-run` and inspect the archive file list for required runtime/docs and absence of generated secrets, machine battery snapshots, tests, and temporary config modifications.
