import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeHostName = "com.opennanobanana.bridge";

function usage() {
  console.log(`Usage: node scripts/doctor.mjs [options]

Options:
  --profile <path>  Chrome user data directory to inspect
  --json            Print machine-readable JSON
  --help            Show this help

Environment:
  CHROME_USER_DATA_DIR       Default Chrome user data directory
  OPENNANOBANANA_CHROME_PROFILE  Alias for CHROME_USER_DATA_DIR
  CHROME_PATH                Optional Chrome executable path`);
}

function parseArgs(argv) {
  const options = {
    profile:
      process.env.CHROME_USER_DATA_DIR ||
      process.env.OPENNANOBANANA_CHROME_PROFILE,
    json: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--profile") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error("--profile requires a path.");
      }
      options.profile = value;
      index += 1;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  return options;
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isExecutable(targetPath) {
  try {
    await fs.access(targetPath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function extensionIdFromKey(key) {
  const publicKeyDer = Buffer.from(key, "base64");
  return createHash("sha256")
    .update(publicKeyDer)
    .digest("hex")
    .slice(0, 32)
    .split("")
    .map((character) => String.fromCharCode(97 + Number.parseInt(character, 16)))
    .join("");
}

async function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/opt/google/chrome/chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  usage();
  process.exit(1);
}

if (options.help) {
  usage();
  process.exit(0);
}

const checks = [];
function check(id, status, message, details = {}) {
  checks.push({ id, status, message, ...details });
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= 20) {
  check("node", "pass", `Node.js ${process.versions.node}`);
} else {
  check("node", "fail", `Node.js 20+ is required; found ${process.versions.node}`);
}

const chromePath = await findChrome();
if (chromePath) {
  check("chrome", "pass", `Google Chrome found at ${chromePath}`);
} else {
  check(
    "chrome",
    "fail",
    "Google Chrome was not found. Install Chrome or set CHROME_PATH.",
  );
}

let extensionId = null;
try {
  const manifestPath = path.join(root, "extension", "dist", "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (manifest.name !== "OpenNanobanana") {
    throw new Error(`unexpected extension name "${manifest.name}"`);
  }
  if (!manifest.key) {
    throw new Error("the stable extension key is missing");
  }
  extensionId = extensionIdFromKey(manifest.key);
  for (const file of ["background.js", "content.js"]) {
    if (!(await exists(path.join(root, "extension", "dist", file)))) {
      throw new Error(`missing ${file}`);
    }
  }
  check(
    "extension-build",
    "pass",
    "Extension build is ready",
    { extension_id: extensionId },
  );
} catch (error) {
  check(
    "extension-build",
    "fail",
    `Extension build is not ready: ${
      error instanceof Error ? error.message : String(error)
    }. Run npm run build.`,
  );
}

try {
  for (const file of ["mcp-server.js", "native-host.js"]) {
    if (!(await exists(path.join(root, "mcp-server", "dist", file)))) {
      throw new Error(`missing ${file}`);
    }
  }
  check("mcp-build", "pass", "MCP server build is ready");
} catch (error) {
  check(
    "mcp-build",
    "fail",
    `MCP server build is not ready: ${
      error instanceof Error ? error.message : String(error)
    }. Run npm run build.`,
  );
}

const profilePath = path.resolve(
  options.profile || path.join(os.homedir(), ".config", "google-chrome"),
);
if (await exists(profilePath)) {
  check("chrome-profile", "pass", `Chrome profile found at ${profilePath}`);
  if (!(await exists(path.join(profilePath, "Local State")))) {
    check(
      "chrome-profile-state",
      "warn",
      "Chrome profile has no Local State file yet; this is normal for a new profile.",
    );
  }
} else {
  check(
    "chrome-profile",
    "fail",
    `Chrome profile does not exist: ${profilePath}`,
  );
}

const nativeManifestPath = path.join(
  profilePath,
  "NativeMessagingHosts",
  `${nativeHostName}.json`,
);
try {
  const manifest = JSON.parse(await fs.readFile(nativeManifestPath, "utf8"));
  if (manifest.name !== nativeHostName) {
    throw new Error(`unexpected native host name "${manifest.name}"`);
  }
  if (!extensionId || !manifest.allowed_origins?.includes(`chrome-extension://${extensionId}/`)) {
    throw new Error("allowed_origins does not include the current extension ID");
  }
  if (typeof manifest.path !== "string" || !(await exists(manifest.path))) {
    throw new Error("the native host wrapper does not exist");
  }
  if (!(await isExecutable(manifest.path))) {
    throw new Error("the native host wrapper is not executable");
  }
  const wrapper = await fs.readFile(manifest.path, "utf8");
  if (!wrapper.includes(path.join("mcp-server", "dist", "native-host.js"))) {
    throw new Error("the native host wrapper points to an unexpected server path");
  }
  check(
    "native-host",
    "pass",
    "Native messaging host is installed",
    { manifest: nativeManifestPath },
  );
} catch (error) {
  check(
    "native-host",
    "fail",
    `Native messaging host is not installed correctly: ${
      error instanceof Error ? error.message : String(error)
    }. Run npm run install:host.`,
  );
}

const stateHome =
  process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
const socketPath = path.join(stateHome, "opennanobanana", "bridge.sock");
try {
  const stats = await fs.stat(socketPath);
  if ((stats.mode & 0o777) !== 0o600) {
    throw new Error(`expected mode 0600, found ${(stats.mode & 0o777).toString(8)}`);
  }
  check("bridge-socket", "pass", `Bridge socket is ready at ${socketPath}`);
} catch (error) {
  check(
    "bridge-socket",
    "warn",
    `Bridge socket is not active: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
}

const openCodeConfigPath = path.join(
  os.homedir(),
  ".config",
  "opencode",
  "opencode.json",
);
try {
  const config = JSON.parse(await fs.readFile(openCodeConfigPath, "utf8"));
  const server = config.mcp?.servers?.opennanobanana;
  if (!server) {
    throw new Error("the opennanobanana MCP server is not registered");
  }
  const command = Array.isArray(server.command) ? server.command : [server.command];
  const serverPath = command.find(
    (part) => typeof part === "string" && part.endsWith("mcp-server.js"),
  );
  if (!serverPath) {
    throw new Error("the MCP command does not reference mcp-server.js");
  }
  if (!(await exists(serverPath))) {
    throw new Error(`the MCP server path does not exist: ${serverPath}`);
  }
  check(
    "opencode",
    "pass",
    "OpenCode MCP registration is valid",
    { config: openCodeConfigPath },
  );
} catch (error) {
  const missing = !(await exists(openCodeConfigPath));
  check(
    "opencode",
    missing ? "warn" : "fail",
    missing
      ? "OpenCode configuration was not found; skipping OpenCode registration check."
      : `OpenCode configuration needs attention: ${
          error instanceof Error ? error.message : String(error)
        }`,
  );
}

const summary = {
  total: checks.length,
  passed: checks.filter((item) => item.status === "pass").length,
  warnings: checks.filter((item) => item.status === "warn").length,
  failed: checks.filter((item) => item.status === "fail").length,
};

if (options.json) {
  console.log(JSON.stringify({ ok: summary.failed === 0, summary, checks }, null, 2));
} else {
  console.log("OpenNanobanana doctor\n");
  for (const item of checks) {
    const symbol = item.status === "pass" ? "✓" : item.status === "warn" ? "!" : "✗";
    console.log(`${symbol} ${item.message}`);
  }
  console.log(
    `\n${summary.passed} passed, ${summary.warnings} warning(s), ${summary.failed} error(s).`,
  );
  if (summary.failed > 0) {
    console.log("Fix the errors above, then run npm run doctor again.");
  } else if (summary.warnings > 0) {
    console.log("No blocking errors. Warnings may be expected before Chrome or the MCP server is running.");
  }
}

process.exitCode = summary.failed > 0 ? 1 : 0;
