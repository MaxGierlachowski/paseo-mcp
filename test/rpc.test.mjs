import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

test("the Paseo SDK accepts the workspace contracts at plugin load", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-mcp-contracts-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, "rpc.mjs");
  await build({
    entryPoints: [new URL("../shared/rpc.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
  });
  const { agentboxAvailable, workspaceCard } = await import(pathToFileURL(outfile).href);
  assert.equal(agentboxAvailable.event.parse(true), true);
  assert.deepEqual(workspaceCard.input.parse({ workspaceId: "sample" }), { workspaceId: "sample" });
});
