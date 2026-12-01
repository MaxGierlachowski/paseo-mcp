// The stdio launcher the plugin writes to ~/.local/bin/paseo-mcp: written on load, re-synced when
// config.json changes, and self-healing when the checkout it points at was deleted by an update.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const tmp = () => mkdtempSync(join(tmpdir(), "paseo-mcp-launcher-"));
let launcher;

before(async () => {
  // The plugin side is bundled by Paseo, not compiled by tsc; bundle it the same way for the test.
  const outfile = join(tmp(), "launcher.mjs");
  await build({
    entryPoints: [new URL("../server/plugin/launcher.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "silent",
  });
  launcher = await import(pathToFileURL(outfile).href);
});

/** A fake plugin checkout whose bin/paseo-mcp prints its name and arguments. */
function checkout(root, name, id = "paseo-mcp") {
  const dir = join(root, "plugins", name, "checkout");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "paseo-plugin.json"), JSON.stringify({ id }));
  writeFileSync(join(dir, "bin", "paseo-mcp"), `#!/bin/sh\necho "${name} $*"\n`);
  chmodSync(join(dir, "bin", "paseo-mcp"), 0o755);
  return dir;
}

function setConfig(home, plugins) {
  writeFileSync(join(home, "config.json"), JSON.stringify({ pluginsEnabled: true, plugins }));
}

/** Runs the launcher like Hermes does: only PATH and HOME. */
function run(file, env = {}) {
  return spawnSync(file, ["--flag", "two words"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  });
}

async function withHome(fn) {
  const home = tmp();
  const prev = { h: process.env.PASEO_HOME, l: process.env.PASEO_MCP_LAUNCHER };
  process.env.PASEO_HOME = home;
  process.env.PASEO_MCP_LAUNCHER = join(home, "bin", "paseo-mcp");
  try {
    await fn(home, process.env.PASEO_MCP_LAUNCHER);
  } finally {
    for (const [k, v] of [["PASEO_HOME", prev.h], ["PASEO_MCP_LAUNCHER", prev.l]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("syncLauncher writes a launcher for the configured checkout and leaves it unchanged after", async () => {
  await withHome(async (home, file) => {
    const dir = checkout(home, "v1");
    setConfig(home, { other: { path: checkout(home, "other", "something-else") }, "paseo-mcp": { path: dir } });
    const first = await launcher.syncLauncher();
    assert.equal(first.status, "written");
    assert.equal(first.pluginDirectory, dir);
    assert.equal((await launcher.syncLauncher()).status, "unchanged");
    const result = run(file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "v1 --flag two words\n");
  });
});

test("the launcher finds the current checkout in config.json when its target was deleted", async () => {
  await withHome(async (home, file) => {
    const old = checkout(home, "old");
    setConfig(home, { "paseo-mcp": { path: old } });
    await launcher.syncLauncher();
    // A plugin update: new checkout recorded, old one deleted, launcher not rewritten.
    setConfig(home, { "paseo-mcp": { path: checkout(home, "new") } });
    rmSync(join(home, "plugins", "old"), { recursive: true });
    const result = run(file); // no PASEO_HOME: the daemon's one is baked in
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "new --flag two words\n");
  });
});

test("the client's PASEO_HOME wins over the baked-in one", async () => {
  await withHome(async (home, file) => {
    setConfig(home, { "paseo-mcp": { path: checkout(home, "gone") } });
    await launcher.syncLauncher();
    rmSync(join(home, "plugins", "gone"), { recursive: true });
    const other = tmp();
    setConfig(other, { "paseo-mcp": { path: checkout(other, "elsewhere") } });
    const result = run(file, { PASEO_HOME: other });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "elsewhere --flag two words\n");
  });
});

test("a missing target with no plugin to fall back to fails with a clear message", async () => {
  await withHome(async (home, file) => {
    const old = checkout(home, "old");
    setConfig(home, { "paseo-mcp": { path: old } });
    await launcher.syncLauncher();
    rmSync(join(home, "plugins", "old"), { recursive: true });

    setConfig(home, { other: { path: checkout(home, "other", "something-else") } });
    let result = run(file);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /paseo-mcp: .*old\/checkout\/bin\/paseo-mcp is gone and no plugin in .*config\.json has the id paseo-mcp/);

    writeFileSync(join(home, "config.json"), "{ not json");
    result = run(file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is gone and .*config\.json cannot be read/);

    const broken = checkout(home, "broken");
    rmSync(join(broken, "bin", "paseo-mcp"));
    setConfig(home, { "paseo-mcp": { path: broken } });
    result = run(file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /broken\/checkout\/bin\/paseo-mcp is missing; reinstall the plugin/);
  });
});

test("paths with spaces and quotes survive the shell", async () => {
  await withHome(async (home, file) => {
    setConfig(home, { "paseo-mcp": { path: checkout(home, "it's a dir") } });
    await launcher.syncLauncher();
    const result = run(file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "it's a dir --flag two words\n");
  });
});

test("syncLauncher never overwrites a file it did not write", async () => {
  await withHome(async (home, file) => {
    setConfig(home, { "paseo-mcp": { path: checkout(home, "v1") } });
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(file, "#!/bin/sh\necho mine\n");
    assert.equal((await launcher.syncLauncher()).status, "foreign-file");
    assert.equal(readFileSync(file, "utf8"), "#!/bin/sh\necho mine\n");
  });
});

test("a launcher from an older version is taken over and rewritten", async () => {
  await withHome(async (home, file) => {
    setConfig(home, { "paseo-mcp": { path: checkout(home, "v1") } });
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(file, '#!/bin/sh\n# managed-by: paseo plugin paseo-mcp\nexec "/gone/bin/paseo-mcp" "$@"\n');
    assert.equal((await launcher.syncLauncher()).status, "written");
    assert.equal(run(file).stdout, "v1 --flag two words\n");
  });
});

test("watchLauncher re-syncs when config.json changes", async () => {
  await withHome(async (home, file) => {
    setConfig(home, { "paseo-mcp": { path: checkout(home, "old") } });
    await launcher.syncLauncher();
    const states = [];
    const stop = launcher.watchLauncher((state) => states.push(state), 20);
    try {
      await new Promise((r) => setTimeout(r, 100));
      const fresh = checkout(home, "new");
      setConfig(home, { "paseo-mcp": { path: fresh } });
      const deadline = Date.now() + 5000;
      while (!states.some((s) => s.status === "written") && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(states.find((s) => s.status === "written")?.pluginDirectory, fresh);
      assert.match(readFileSync(file, "utf8"), /plugins\/new\/checkout\/bin\/paseo-mcp/);
    } finally {
      stop();
    }
  });
});
