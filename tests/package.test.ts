import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = new URL("../", import.meta.url)
const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))
const entries = {
  ".": "./src/server/index.ts",
  "./rpc": "./src/rpc.ts",
  "./tui": "./src/tui.tsx",
  "./gui-experimental": "./gui/plugin.toml",
}

function packedFiles(): { path: string }[] {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error("Exécuter les tests avec npm test")
  const output = execFileSync(process.execPath, [
    npm, "pack", "--dry-run", "--offline", "--ignore-scripts", "--json",
  ], { cwd: fileURLToPath(root), encoding: "utf8", timeout: 15_000 })
  const [{ files }]: [{ files: { path: string }[] }] = JSON.parse(output)
  return files
}

describe("distribution publique", () => {
  it("autorise la publication sous GPLv3 et expose les quatre points d’entrée", () => {
    expect(manifest.private).not.toBe(true)
    expect(manifest.license).toBe("GPL-3.0-only")
    expect(manifest.exports).toEqual(entries)
    for (const entry of Object.values(entries)) {
      expect(existsSync(new URL(entry, root)), entry).toBe(true)
    }
  })

  it("garde la version Desktop cohérente avec celle du paquet npm", () => {
    const gui = readFileSync(new URL("gui/plugin.toml", root), "utf8")
    const version = /^version\s*=\s*"([^"]+)"$/m.exec(gui)?.[1]
    expect(version).toBe(manifest.version)
  })

  it("archive uniquement les fichiers d’exécution et la documentation publique", () => {
    const files = packedFiles()
    expect(files.map(({ path }) => path).sort()).toEqual([
      "LICENSE",
      "README.fr.md",
      "README.md",
      "docs/validation.md",
      "gui/client.ts",
      "gui/init.ts",
      "gui/plugin.toml",
      "package.json",
      "src/platform/index.ts",
      "src/platform/linux.ts",
      "src/platform/macos.ts",
      "src/platform/windows.ts",
      "src/rpc.ts",
      "src/server/index.ts",
      "src/server/state.ts",
      "src/shared/battery.ts",
      "src/shared/config.ts",
      "src/shared/policy.ts",
      "src/tui.tsx",
    ].sort())
  }, 20_000)

  it("exclut les chemins de profils locaux et secrets reconnaissables des fichiers distribués", () => {
    const localProfile = /\/(?:Users|home)\/[^/\s"'`]+\/|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+[\\/]/
    const credential = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:npm|ghp)_[A-Za-z0-9]{30,}\b/
    for (const { path } of packedFiles()) {
      const content = readFileSync(new URL(path, root), "utf8")
      expect(content, path).not.toMatch(localProfile)
      expect(content, path).not.toMatch(credential)
    }
  }, 20_000)
})
