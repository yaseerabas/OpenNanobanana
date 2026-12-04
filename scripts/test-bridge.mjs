import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempStateHome = await fs.mkdtemp(path.join(os.tmpdir(), "opennanobanana-test-"));
const stateDir = path.join(tempStateHome, "opennanobanana");
const socketPath = path.join(stateDir, "bridge.sock");
const outputPath = path.join(os.tmpdir(), `opennanobanana-test-${process.pid}.png`);
const pngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nKAAAAAASUVORK5CYII=";

async function waitForSocket() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await fs.access(socketPath);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("MCP bridge socket did not appear.");
}

function encode(message) {
  const payload = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

class Decoder {
  buffer = Buffer.alloc(0);

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (this.buffer.length < length + 4) break;
      const payload = this.buffer.subarray(4, length + 4);
      this.buffer = this.buffer.subarray(length + 4);
      messages.push(JSON.parse(payload.toString("utf8")));
    }
    return messages;
  }
}

let client;
let socket;
const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(root, "mcp-server", "dist", "mcp-server.js")],
  cwd: root,
  env: { ...process.env, XDG_STATE_HOME: tempStateHome },
  stderr: "pipe",
});
transport.stderr?.on("data", (chunk) => process.stderr.write(chunk));

try {
  client = new Client({ name: "bridge-test", version: "1.0.0" });
  await client.connect(transport);
  await waitForSocket();

  socket = net.createConnection(socketPath);
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const decoder = new Decoder();
  socket.on("data", (chunk) => {
    for (const message of decoder.push(chunk)) {
      if (message.type !== "generate_image") continue;
      if (message.prompt === "rate limit") {
        socket.write(
          encode({
            id: message.id,
            ok: false,
            error: {
              code: "GEMINI_RATE_LIMITED",
              message: "You've reached your limit.",
              retryable: true,
            },
          }),
        );
        continue;
      }
      socket.write(
        encode({
          id: message.id,
          ok: true,
          data: {
            data_base64: pngBase64,
            mime_type: "image/png",
            width: 1,
            height: 1,
          },
        }),
      );
    }
  });

  const result = await client.callTool({
    name: "opennanobanana_generate_image",
    arguments: {
      prompt: "test image",
      output_path: outputPath,
      aspect_ratio: "1:1",
    },
  });

  assert.equal(result.isError, undefined);
  const saved = await fs.readFile(outputPath);
  assert.equal(saved.toString("base64"), pngBase64);

  const failure = await client.callTool({
    name: "opennanobanana_generate_image",
    arguments: {
      prompt: "rate limit",
      output_path: `${outputPath}.error.png`,
      aspect_ratio: "1:1",
    },
  });
  assert.equal(failure.isError, true);
  const failureText = failure.content.find((item) => item.type === "text")?.text;
  assert.equal(typeof failureText, "string");
  const failurePayload = JSON.parse(failureText);
  assert.equal(failurePayload.ok, false);
  assert.equal(failurePayload.error.code, "GEMINI_RATE_LIMITED");
  assert.equal(failurePayload.error.retryable, true);
  assert.match(failurePayload.error.message, /reached your limit/i);

  const duplicate = spawn(
    process.execPath,
    [path.join(root, "mcp-server", "dist", "mcp-server.js")],
    {
      cwd: root,
      env: { ...process.env, XDG_STATE_HOME: tempStateHome },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let duplicateStderr = "";
  duplicate.stderr.on("data", (chunk) => {
    duplicateStderr += chunk.toString();
  });
  const duplicateExit = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      duplicate.kill();
      reject(new Error("Duplicate MCP server did not exit after singleton rejection."));
    }, 5000);
    duplicate.once("error", reject);
    duplicate.once("exit", (code) => {
      clearTimeout(timeout);
      resolve(code);
    });
  });
  assert.notEqual(duplicateExit, 0);
  assert.match(duplicateStderr, /already running/i);

  const stillAlive = await client.callTool({
    name: "opennanobanana_generate_image",
    arguments: {
      prompt: "still alive",
      output_path: outputPath,
      aspect_ratio: "1:1",
    },
  });
  assert.equal(stillAlive.isError, undefined);

  console.log("Bridge smoke test passed.");
} finally {
  await client?.close().catch(() => undefined);
  socket?.destroy();
  await fs.rm(outputPath, { force: true }).catch(() => undefined);
  await fs.rm(tempStateHome, { recursive: true, force: true }).catch(() => undefined);
}
