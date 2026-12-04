import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeHostName = "com.opennanobanana.bridge";

function usage() {
  console.log(`Usage: node scripts/install.mjs [options]

Options:
  --profile <path>   Chrome user data directory (the folder containing Local State)
  --opencode          Add the MCP server to ~/.config/opencode/opencode.json
  --no-opencode        Do not modify OpenCode configuration
  --print-config     Print a generic MCP client configuration
  --help              Show this help

Environment:
  CHROME_USER_DATA_DIR       Default Chrome user data directory
  OPENNANOBANANA_CHROME_PROFILE  Alias for CHROME_USER_DATA_DIR`);
}

function parseArgs(argv) {
  const options = {
    profile:
      process.env.CHROME_USER_DATA_DIR ||
        process.env.OPENNANOBANANA_CHROME_PROFILE,
    opencode: false,
    printConfig: false,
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
    } else if (argument === "--opencode") {
      options.opencode = true;
    } else if (argument === "--no-opencode") {
      options.opencode = false;
    } else if (argument === "--print-config") {
      options.printConfig = true;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  return options;
}

function defaultChromeUserDataDir() {
  if (process.platform !== "linux") {
    throw new Error(
      "The automatic native messaging installer currently supports Linux. Use --profile and install the native host manually on other platforms.",
    );
  }
  return path.join(os.homedir(), ".config", "google-chrome");
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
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

const mcpCommand = [
  process.execPath,
  path.join(root, "mcp-server", "dist", "mcp-server.js"),
];

if (options.printConfig) {
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          opennanobanana: {
            command: mcpCommand[0],
            args: mcpCommand.slice(1),
          },
        },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

let profilePath = path.resolve(options.profile || defaultChromeUserDataDir());
const profileName = path.basename(profilePath);
if (
  (profileName === "Default" || /^Profile \d+$/.test(profileName)) &&
  (await exists(path.join(path.dirname(profilePath), "Local State")))
) {
  console.warn(
    `--profile should point to the Chrome user data directory, not the individual "${profileName}" folder. Using its parent directory.`,
  );
  profilePath = path.dirname(profilePath);
}

if (!(await exists(profilePath))) {
  console.warn(`Chrome user data directory does not exist yet: ${profilePath}`);
}

const extensionManifestPath = path.join(root, "extension", "manifest.json");
const extensionManifest = JSON.parse(
  await fs.readFile(extensionManifestPath, "utf8"),
);

if (!extensionManifest.key) {
  throw new Error("extension/manifest.json must contain a stable public key.");
}

const publicKeyDer = Buffer.from(extensionManifest.key, "base64");
const extensionId = createHash("sha256")
  .update(publicKeyDer)
  .digest("hex")
  .slice(0, 32)
  .split("")
  .map((character) => String.fromCharCode(97 + Number.parseInt(character, 16)))
  .join("");

const nativeHostsDir = path.join(profilePath, "NativeMessagingHosts");
await fs.mkdir(nativeHostsDir, { recursive: true });

const nativeHostPath = path.join(root, "mcp-server", "native-host.sh");
await fs.chmod(nativeHostPath, 0o755);

const generatedHostPath = path.join(
  root,
  "mcp-server",
  "native-host.generated.sh",
);
const generatedHost = `#!/usr/bin/env bash\nset -euo pipefail\nexec ${shellQuote(
  process.execPath,
)} ${shellQuote(path.join(root, "mcp-server", "dist", "native-host.js"))}\n`;
await fs.writeFile(generatedHostPath, generatedHost, { mode: 0o755 });

const hostManifest = {
  name: nativeHostName,
  description: "Bridge between the OpenNanobanana extension and local MCP server.",
  path: generatedHostPath,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`],
};

const hostManifestPath = path.join(nativeHostsDir, `${nativeHostName}.json`);
await fs.writeFile(hostManifestPath, JSON.stringify(hostManifest, null, 2));
for (const legacyHostName of [
  "com.gemini_image_mcp.bridge",
  "com.opencode.gemini_image",
]) {
  await fs
    .rm(path.join(nativeHostsDir, `${legacyHostName}.json`), {
      force: true,
    })
    .catch(() => undefined);
}

console.log(`Extension ID: ${extensionId}`);
console.log(`Chrome user data directory: ${profilePath}`);
console.log(`Native host manifest: ${hostManifestPath}`);

if (options.opencode) {
  const configPath = path.join(
    os.homedir(),
    ".config",
    "opencode",
    "opencode.json",
  );

  let config = {};
  let canUpdate = true;
  try {
    config = JSON.parse(await fs.readFile(configPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      canUpdate = false;
      console.error(
        `Could not parse ${configPath}. Add the MCP server manually with --print-config.`,
      );
    }
  }

  if (canUpdate) {
    config.mcp ||= {};
    config.mcp.servers ||= {};
    delete config.mcp.servers["gemini-image"];
    config.mcp.servers.opennanobanana = {
      type: "local",
      command: mcpCommand,
    };

    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
    console.log(`OpenCode MCP config updated: ${configPath}`);
  }
}

if (!(await exists(path.join(root, "mcp-server", "dist", "mcp-server.js")))) {
  console.warn("Build output is missing. Run: npm run build");
}

console.log("");
console.log("Extension installation:");
console.log("1. Open chrome://extensions in the Chrome profile you want to use.");
console.log("2. Enable Developer mode.");
console.log("3. Click Load unpacked.");
console.log(`4. Select: ${path.join(root, "extension", "dist")}`);
console.log("5. Keep Chrome open while using the MCP.");
console.log("");
console.log("Verify OpenCode with: opencode mcp list");
