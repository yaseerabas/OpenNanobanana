import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import puppeteer from "puppeteer-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturePath = path.join(root, "tests", "e2e", "fixtures", "mock-gemini.html");
const fixture = await fs.readFile(fixturePath, "utf8");
const tempBase = "/tmp/opencode";
await fs.mkdir(tempBase, { recursive: true });
const tempDir = await fs.mkdtemp(path.join(tempBase, "opennanobanana-chain-"));
const profilePath = path.join(tempDir, "chrome-profile");
const stateHome = path.join(tempDir, "state");
const extensionSource = path.join(root, "extension", "dist");
const extensionTestDir = path.join(tempDir, "extension");
const outputPath = path.join(tempDir, "output", "chain-test.png");

let browser;
let client;
let server;
let lastReport = null;

async function waitFor(predicate, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/opt/google/chrome/chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error("Could not find Chrome. Set CHROME_PATH to its executable.");
}

async function startMockServer() {
  server = http.createServer(async (request, response) => {
    if (request.method === "POST" && request.url === "/report") {
      const chunks = [];
      for await (const chunk of request) {
        chunks.push(chunk);
      }
      lastReport = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(204);
      response.end();
      return;
    }

    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(fixture);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The mock Gemini server did not return a TCP address.");
  }
  return `http://127.0.0.1:${address.port}`;
}

async function createTestExtension(mockOrigin) {
  await fs.cp(extensionSource, extensionTestDir, { recursive: true });

  const backgroundPath = path.join(extensionTestDir, "background.js");
  const background = await fs.readFile(backgroundPath, "utf8");
  const productionUrl = 'const GEMINI_URL = "https://gemini.google.com/app";';
  assert(
    background.includes(productionUrl),
    "Could not find the Gemini URL in the built extension.",
  );
  await fs.writeFile(
    backgroundPath,
    background.replace(
      productionUrl,
      `const GEMINI_URL = ${JSON.stringify(`${mockOrigin}/app`)};`,
    ),
  );

  const manifestPath = path.join(extensionTestDir, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.host_permissions = [
    `${mockOrigin}/*`,
    ...manifest.host_permissions.filter(
      (permission) => permission !== "https://gemini.google.com/*",
    ),
  ];
  manifest.content_scripts[0].matches = [`${mockOrigin}/*`];
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function installNativeHost() {
  await fs.mkdir(profilePath, { recursive: true });
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "install.mjs"),
      "--profile",
      profilePath,
      "--no-opencode",
    ],
    { cwd: root, encoding: "utf8" },
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Native host installer failed:\n${result.stderr}`);
  }
}

async function main() {
  const mockOrigin = await startMockServer();
  await createTestExtension(mockOrigin);
  await installNativeHost();

  let stderr = "";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "mcp-server", "dist", "mcp-server.js")],
    cwd: root,
    env: { ...process.env, XDG_STATE_HOME: stateHome },
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
    process.stderr.write(chunk);
  });

  client = new Client({ name: "opennanobanana-chain-test", version: "1.0.0" });
  await client.connect(transport);
  await waitFor(
    () => stderr.includes("Bridge listening on"),
    10_000,
    "the MCP bridge to start",
  );

  browser = await puppeteer.launch({
    executablePath: await resolveChromePath(),
    userDataDir: profilePath,
    env: { ...process.env, XDG_STATE_HOME: stateHome },
    headless: false,
    enableExtensions: true,
    defaultViewport: null,
    ignoreDefaultArgs: ["--password-store=basic"],
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--enable-unsafe-extension-debugging",
      "--disable-dev-shm-usage",
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    ],
  });

  const extension = await browser.installExtension(extensionTestDir);
  assert.equal(extension.name, "OpenNanobanana");

  const pages = await browser.pages();
  const activePage = pages[0] || (await browser.newPage());
  await extension.triggerAction(activePage);
  await activePage.goto(`chrome-extension://${extension.id}/manifest.json`);
  await new Promise((resolve) => setTimeout(resolve, 250));

  const prompt = "A full-chain E2E banana illustration";
  const result = await client.callTool({
    name: "opennanobanana_generate_image",
    arguments: {
      prompt,
      output_path: outputPath,
      aspect_ratio: "16:9",
    },
  });

  assert.equal(result.isError, undefined, JSON.stringify(result));
  const text = result.content.find((item) => item.type === "text")?.text;
  assert.equal(typeof text, "string", "The MCP tool did not return text.");
  const payload = JSON.parse(text);

  assert.equal(payload.ok, true);
  assert.equal(payload.path, outputPath);
  assert.equal(payload.mime_type, "image/png");
  assert.equal(payload.width, 512);
  assert.equal(payload.height, 288);
  assert.equal(payload.aspect_ratio, "16:9");
  assert.deepEqual(lastReport, {
    prompt,
    aspect_ratio: "16:9",
  });

  const image = await fs.readFile(outputPath);
  assert.equal(image.subarray(1, 4).toString(), "PNG");
  assert.equal(image.readUInt32BE(16), 512);
  assert.equal(image.readUInt32BE(20), 288);
  assert.equal(image.length, payload.bytes);

  await new Promise((resolve) => setTimeout(resolve, 500));
  const openPages = await browser.pages();
  assert(
    !openPages.some((page) => page.url().startsWith(mockOrigin)),
    "The successful generation tab should be closed.",
  );

  const failure = await client.callTool({
    name: "opennanobanana_generate_image",
    arguments: {
      prompt: "rate limit",
      output_path: path.join(tempDir, "output", "chain-error.png"),
      aspect_ratio: "1:1",
    },
  });
  assert.equal(failure.isError, true, JSON.stringify(failure));
  const failureText = failure.content.find((item) => item.type === "text")?.text;
  assert.equal(typeof failureText, "string");
  const failurePayload = JSON.parse(failureText);
  assert.equal(failurePayload.ok, false);
  assert.equal(failurePayload.error.code, "GEMINI_RATE_LIMITED");
  assert.equal(failurePayload.error.retryable, true);
  assert.match(failurePayload.error.message, /reached your limit/i);

  console.log("Full-chain E2E test passed.");
}

try {
  await main();
} finally {
  await client?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await fs.rm(tempDir, { recursive: true, force: true });
}
