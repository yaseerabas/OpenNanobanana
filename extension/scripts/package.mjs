import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distDir = path.join(packageRoot, "dist");
const outputPath = path.join(distDir, "opennanobanana-extension.zip");

await fs.rm(outputPath, { force: true });

const result = spawnSync(
  "zip",
  ["-r", "-q", outputPath, "manifest.json", "background.js", "content.js"],
  { cwd: distDir, stdio: "inherit" },
);

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  throw new Error(`zip exited with code ${result.status}`);
}

console.log(`Extension archive: ${outputPath}`);
