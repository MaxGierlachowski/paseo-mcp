// Bundles the two plugin entries into one file each (server/bundle.js, client/bundle.js) and points
// the entries at them. Paseo compiles a plugin at every daemon start and reads each imported file,
// type declarations included; with one file that takes about half as long.
import { build } from "esbuild";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Provided by Paseo.
const sdk = ["@getpaseo/plugin", "@getpaseo/plugin/*", "zod"];
const targets = [
  { entry: "index.server.ts", side: "server", platform: "node", external: sdk },
  {
    entry: "index.client.tsx",
    side: "client",
    platform: "neutral",
    mainFields: ["module", "main"],
    external: [...sdk, "@tanstack/react-query", "react", "react/*", "react-native"],
  },
];

/** `dir`: the staged plugin with its production node_modules. */
export async function bundlePlugin(dir) {
  for (const { entry, side, ...options } of targets) {
    await build({
      ...options,
      entryPoints: [join(dir, entry)],
      absWorkingDir: dir,
      outfile: join(dir, side, "bundle.js"),
      bundle: true,
      format: "esm",
      jsx: "automatic",
      logLevel: "error",
    });
    await writeFile(join(dir, entry), `export { default } from "./${side}/bundle.js";\n`);
  }
}
