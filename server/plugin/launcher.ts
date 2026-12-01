// A stable command for stdio clients. Git and npm installs land in a new versioned folder on every
// update, so a client needs one path that follows them: ~/.local/bin/paseo-mcp, rewritten on every
// load and whenever $PASEO_HOME/config.json changes to point at the current checkout. If that
// checkout is gone anyway, the script looks the current one up in config.json itself. It never
// overwrites a file it did not write.
import { existsSync, unwatchFile, watchFile } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expandHome, paseoHome } from "../config.js";

const MANIFEST_ID = "paseo-mcp";
// The same marker as the earlier local plugin, so this one takes over its launcher.
const MARKER = "# managed-by: paseo plugin paseo-mcp";

export type LauncherStatus = "written" | "unchanged" | "foreign-file" | "plugin-not-found";

export interface LauncherState {
  pluginDirectory: string | null;
  launcherPath: string;
  /** dist/index.js of the checkout. */
  entry: string | null;
  built: boolean;
  status: LauncherStatus;
}

export function launcherPath(): string {
  return expandHome(process.env.PASEO_MCP_LAUNCHER ?? "~/.local/bin/paseo-mcp");
}

/**
 * The server bundle is evaluated without a module path, so find this plugin's checkout the way the
 * daemon does: the configured directory whose manifest carries our ID. Git and npm installs are
 * recorded as directory sources too.
 */
export async function findPluginDirectory(): Promise<string | null> {
  let plugins: Record<string, { path?: string }> = {};
  try {
    plugins = JSON.parse(await readFile(path.join(paseoHome(), "config.json"), "utf8")).plugins ?? {};
  } catch {
    return null;
  }
  for (const entry of Object.values(plugins)) {
    if (!entry?.path) continue;
    try {
      const manifest = JSON.parse(await readFile(path.join(entry.path, "paseo-plugin.json"), "utf8"));
      if (manifest.id === MANIFEST_ID) return entry.path;
    } catch {
      // Not a readable plugin checkout; keep looking.
    }
  }
  return null;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// Run by the launcher when the checkout it points at is gone, e.g. a plugin update reloaded the
// plugin before it wrote the new path to config.json and then deleted the old checkout. Same lookup
// as findPluginDirectory; prints the command or explains on stderr.
const RESOLVE_SCRIPT = [
  `const fs = require("fs"), path = require("path");`,
  `const fail = (m) => { process.stderr.write("paseo-mcp: " + m + "\\n"); process.exit(1); };`,
  `const file = path.join(process.env.PASEO_HOME, "config.json");`,
  `let plugins;`,
  `try { plugins = JSON.parse(fs.readFileSync(file, "utf8")).plugins || {}; }`,
  `catch (e) { fail(process.env.STALE + " is gone and " + file + " cannot be read (" + e.message + ")"); }`,
  `for (const entry of Object.values(plugins)) {`,
  `  if (!entry || !entry.path) continue;`,
  `  let id; try { id = JSON.parse(fs.readFileSync(path.join(entry.path, "paseo-plugin.json"), "utf8")).id; } catch { continue; }`,
  `  if (id !== "${MANIFEST_ID}") continue;`,
  `  const bin = path.join(entry.path, "bin", "paseo-mcp");`,
  `  if (!fs.existsSync(bin)) fail(bin + " is missing; reinstall the plugin with paseo plugin install");`,
  `  process.stdout.write(bin); process.exit(0);`,
  `}`,
  `fail(process.env.STALE + " is gone and no plugin in " + file + " has the id ${MANIFEST_ID}; install it with paseo plugin install, or point the client at bin/paseo-mcp of a checkout");`,
].join("\n");

export function launcherScript(pluginDirectory: string, home = paseoHome()): string {
  return [
    "#!/bin/sh",
    MARKER,
    "# Rewritten whenever the plugin loads, so it follows updates. Remove it with the plugin.",
    "# If the checkout below is gone, the current one is looked up in $PASEO_HOME/config.json.",
    `TARGET=${shellQuote(path.join(pluginDirectory, "bin", "paseo-mcp"))}`,
    `if [ ! -f "$TARGET" ]; then`,
    `  [ -n "$PASEO_HOME" ] || PASEO_HOME=${shellQuote(home)}`,
    `  if ! command -v node >/dev/null 2>&1; then`,
    `    echo "paseo-mcp: $TARGET is gone and node is not on PATH to find the current checkout" >&2`,
    `    exit 1`,
    `  fi`,
    `  TARGET=$(PASEO_HOME="$PASEO_HOME" STALE="$TARGET" node -e ${shellQuote(RESOLVE_SCRIPT)}) || exit 1`,
    `fi`,
    `exec "$TARGET" "$@"`,
    "",
  ].join("\n");
}

/** Points the launcher at the current checkout. Never overwrites a file it did not write. */
export async function syncLauncher(): Promise<LauncherState> {
  const target = launcherPath();
  const pluginDirectory = await findPluginDirectory();
  if (!pluginDirectory) {
    return { pluginDirectory, launcherPath: target, entry: null, built: false, status: "plugin-not-found" };
  }
  const entry = path.join(pluginDirectory, "dist", "index.js");
  const base = { pluginDirectory, launcherPath: target, entry, built: existsSync(entry) };
  const script = launcherScript(pluginDirectory);
  const current = await readFile(target, "utf8").catch(() => null);
  if (current === script) return { ...base, status: "unchanged" };
  if (current !== null && !current.includes(MARKER)) return { ...base, status: "foreign-file" };
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, script, { mode: 0o755 });
  await chmod(temporary, 0o755);
  await rename(temporary, target);
  return { ...base, status: "written" };
}

/**
 * Re-syncs the launcher whenever $PASEO_HOME/config.json changes. A plugin update reloads the plugin
 * before it records the new checkout there, so the sync on load alone still sees the old one.
 */
export function watchLauncher(onState: (state: LauncherState) => void, intervalMs = 2000): () => void {
  const file = path.join(paseoHome(), "config.json");
  let running: Promise<void> = Promise.resolve();
  const listener = () => {
    running = running.then(() =>
      syncLauncher()
        .then(onState)
        .catch((e: unknown) => console.error({ err: e }, "paseo-mcp: could not write the launcher")),
    );
  };
  // Polling the file survives the atomic replace (write + rename) the daemon may use.
  watchFile(file, { interval: intervalMs, persistent: false }, listener);
  return () => unwatchFile(file, listener);
}
