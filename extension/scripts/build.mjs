import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distDir = path.join(packageRoot, "dist");

await fs.rm(distDir, { recursive: true, force: true });
await fs.mkdir(distDir, { recursive: true });

await Promise.all([
  fs.copyFile(
    path.join(packageRoot, "manifest.json"),
    path.join(distDir, "manifest.json"),
  ),
  fs.copyFile(
    path.join(packageRoot, "src", "background.js"),
    path.join(distDir, "background.js"),
  ),
  fs.copyFile(
    path.join(packageRoot, "src", "content.js"),
    path.join(distDir, "content.js"),
  ),
]);

console.log(`Extension built at ${distDir}`);
