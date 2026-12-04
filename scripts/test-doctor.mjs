import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempBase = "/tmp/opencode";
await fs.mkdir(tempBase, { recursive: true });
const tempDir = await fs.mkdtemp(path.join(tempBase, "opennanobanana-doctor-"));
const homeDir = path.join(tempDir, "home");
const profilePath = path.join(tempDir, "chrome-profile");
const stateHome = path.join(tempDir, "state");
const chromePath = path.join(tempDir, "chrome");

function run(args, env = {}) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "doctor.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

try {
  await fs.mkdir(homeDir, { recursive: true });
  await fs.writeFile(chromePath, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });

  const install = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "install.mjs"),
      "--profile",
      profilePath,
      "--no-opencode",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(install.status, 0, install.stderr);

  const env = {
    HOME: homeDir,
    XDG_STATE_HOME: stateHome,
    CHROME_PATH: chromePath,
  };

  const healthy = run(["--profile", profilePath, "--json"], env);
  assert.equal(healthy.status, 0, healthy.stderr || healthy.stdout);
  const report = JSON.parse(healthy.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.summary.failed, 0);
  assert.equal(
    report.checks.find((item) => item.id === "extension-build")?.status,
    "pass",
  );
  assert.equal(
    report.checks.find((item) => item.id === "mcp-build")?.status,
    "pass",
  );
  assert.equal(
    report.checks.find((item) => item.id === "native-host")?.status,
    "pass",
  );
  assert.equal(
    report.checks.find((item) => item.id === "bridge-socket")?.status,
    "warn",
  );
  assert.equal(
    report.checks.find((item) => item.id === "opencode")?.status,
    "warn",
  );

  const missingProfile = run(
    ["--profile", path.join(tempDir, "missing-profile"), "--json"],
    env,
  );
  assert.equal(missingProfile.status, 1);
  const failureReport = JSON.parse(missingProfile.stdout);
  assert.equal(failureReport.ok, false);
  assert.equal(
    failureReport.checks.find((item) => item.id === "chrome-profile")?.status,
    "fail",
  );
  assert.equal(
    failureReport.checks.find((item) => item.id === "native-host")?.status,
    "fail",
  );

  const help = run(["--help"], env);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node scripts\/doctor\.mjs/);

  console.log("Doctor checks passed.");
} finally {
  await fs.rm(tempDir, { recursive: true, force: true });
}
