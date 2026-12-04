import { readFileSync, unlinkSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  DEFAULT_GENERATION_TIMEOUT_MS,
  MAX_IMAGE_BYTES,
  SOCKET_PATH,
  STATE_DIR,
} from "./config.js";
import {
  ERROR_CODES,
  OpenNanobananaError,
  normalizeBridgeError,
  toErrorResult,
} from "./errors.js";
import { encodeFrame, FrameDecoder, log, type BridgeMessage } from "./protocol.js";

type PendingRequest = {
  resolve: (message: BridgeMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const pending = new Map<number, PendingRequest>();
let activeSocket: net.Socket | null = null;
let nextRequestId = 1;
let serverLockPath: string | null = null;

async function acquireServerLock(): Promise<void> {
  await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  const candidate = path.join(STATE_DIR, "mcp-server.lock");

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await fs.writeFile(candidate, String(process.pid), {
        flag: "wx",
        mode: 0o600,
      });
      serverLockPath = candidate;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }

      const existingPid = Number(
        (await fs.readFile(candidate, "utf8")).trim(),
      );
      if (Number.isInteger(existingPid) && existingPid > 0) {
        try {
          process.kill(existingPid, 0);
          throw new Error(
            `Another OpenNanobanana MCP server is already running (PID ${existingPid}). Close duplicate OpenCode sessions or restart them so only one MCP server owns the bridge socket.`,
          );
        } catch (processError) {
          if (
            processError instanceof Error &&
            processError.message.includes("already running")
          ) {
            throw processError;
          }
          // Stale lock; remove it and try once more.
        }
      }
      await fs.rm(candidate, { force: true });
    }
  }

  throw new Error("Could not acquire the OpenNanobanana MCP server lock.");
}

function releaseServerLock(): void {
  if (!serverLockPath) {
    return;
  }
  try {
    const current = readFileSync(serverLockPath, "utf8").trim();
    if (current === String(process.pid)) {
      unlinkSync(serverLockPath);
    }
  } catch {
    // Best effort.
  }
}

function rejectPending(error: Error): void {
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.reject(error);
  }
  pending.clear();
}

function handleBridgeMessage(message: BridgeMessage): void {
  if (message.type === "progress") {
    log(`Generation progress: ${String(message.stage || "working")}`);
    return;
  }

  if (message.type === "bridge_connected") {
    log("Chrome extension native host connected.");
    return;
  }

  if (typeof message.id !== "number") {
    return;
  }

  const request = pending.get(message.id);
  if (!request) {
    return;
  }

  pending.delete(message.id);
  clearTimeout(request.timer);

  if (message.ok === false) {
    request.reject(normalizeBridgeError(message.error));
    return;
  }

  request.resolve(message);
}

function attachSocket(socket: net.Socket): void {
  if (activeSocket && activeSocket !== socket) {
    activeSocket.destroy();
  }

  activeSocket = socket;
  const decoder = new FrameDecoder();

  socket.on("data", (chunk: Buffer) => {
    try {
      for (const message of decoder.push(chunk)) {
        handleBridgeMessage(message);
      }
    } catch (error) {
      log(error);
      socket.destroy();
    }
  });

  socket.on("close", () => {
    if (activeSocket === socket) {
      activeSocket = null;
      rejectPending(
        new OpenNanobananaError(
          ERROR_CODES.DISCONNECTED,
          "The Chrome extension disconnected before the image was ready. Check the OpenNanobanana extension and try again.",
        ),
      );
    }
  });

  socket.on("error", (error) => {
    log(`Bridge socket error: ${error.message}`);
  });
}

async function waitForConnection(timeoutMs = 8_000): Promise<net.Socket> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (activeSocket && activeSocket.writable && !activeSocket.destroyed) {
      return activeSocket;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new OpenNanobananaError(
    ERROR_CODES.NOT_CONNECTED,
    "The OpenNanobanana Chrome extension is not connected. Open the Chrome profile where you installed the extension, make sure it is enabled, and approve native messaging if prompted.",
  );
}

async function requestGeneration(input: {
  prompt: string;
  aspectRatio: string;
  timeoutMs: number;
}): Promise<BridgeMessage> {
  const socket = await waitForConnection();
  const id = nextRequestId++;
  const frame = encodeFrame({
    id,
    type: "generate_image",
    prompt: input.prompt,
    aspect_ratio: input.aspectRatio,
  });

  return await new Promise<BridgeMessage>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(
        new OpenNanobananaError(
          ERROR_CODES.GEMINI_TIMEOUT,
          `Gemini did not return an image within ${Math.round(
            input.timeoutMs / 1000,
          )} seconds. The Gemini tab was left open for inspection.`,
        ),
      );
    }, input.timeoutMs);

    pending.set(id, { resolve, reject, timer });

    socket.write(frame, (error) => {
      if (!error) {
        return;
      }
      const request = pending.get(id);
      if (request) {
        clearTimeout(request.timer);
        pending.delete(id);
        request.reject(
          new OpenNanobananaError(
            ERROR_CODES.BRIDGE_ERROR,
            `Could not send the request to Chrome: ${error.message}`,
          ),
        );
      }
    });
  });
}

function extensionFromBase64(base64: string): Buffer {
  const normalized = base64.replace(/\s/g, "");
  if (!normalized) {
    throw new OpenNanobananaError(
      ERROR_CODES.INVALID_IMAGE,
      "Gemini returned an empty image payload.",
    );
  }

  const bytes = Buffer.from(normalized, "base64");
  if (bytes.length === 0) {
    throw new OpenNanobananaError(
      ERROR_CODES.INVALID_IMAGE,
      "Gemini returned an invalid image payload.",
    );
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new OpenNanobananaError(
      ERROR_CODES.IMAGE_TOO_LARGE,
      `Generated image is too large (${bytes.length} bytes; maximum is ${MAX_IMAGE_BYTES} bytes).`,
    );
  }
  return bytes;
}

async function startBridgeServer(): Promise<net.Server> {
  await acquireServerLock();

  try {
    await fs.rm(SOCKET_PATH, { force: true });

    const server = net.createServer(attachSocket);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(SOCKET_PATH, () => {
        server.off("error", reject);
        resolve();
      });
    });

    await fs.chmod(SOCKET_PATH, 0o600);
    log(`Bridge listening on ${SOCKET_PATH}`);
    return server;
  } catch (error) {
    releaseServerLock();
    throw error;
  }
}

const bridgeServer = await startBridgeServer();

const mcpServer = new McpServer({
  name: "opennanobanana",
  version: "0.1.0",
});

mcpServer.registerTool(
  "opennanobanana_generate_image",
  {
    title: "Generate an image with Gemini",
    description:
      "Generate one image through the user's logged-in Google Gemini session using the OpenNanobanana Chrome extension. The image is saved to output_path and the absolute path is returned. Failures return a structured error with code, message, and retryable. Use this for website hero images, illustrations, mockups, and other visual assets.",
    inputSchema: {
      prompt: z
        .string()
        .min(1)
        .max(8_000)
        .describe("Detailed description of the image to generate."),
      output_path: z
        .string()
        .min(1)
        .describe(
          "Absolute path, or path relative to the MCP server working directory, where the PNG/JPEG/WebP image should be saved.",
        ),
      aspect_ratio: z
        .enum(["1:1", "9:16", "3:4", "4:3", "16:9"])
        .default("1:1")
        .describe("Gemini image aspect ratio. Defaults to 1:1."),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ prompt, output_path, aspect_ratio }) => {
    try {
      const resolvedPath = path.resolve(output_path);
      const response = await requestGeneration({
        prompt,
        aspectRatio: aspect_ratio,
        timeoutMs: DEFAULT_GENERATION_TIMEOUT_MS,
      });

      const data = response.data;
      if (!data || typeof data !== "object") {
        throw new OpenNanobananaError(
          ERROR_CODES.BRIDGE_ERROR,
          "The Chrome extension returned an invalid response.",
        );
      }

      const image = data as Record<string, unknown>;
      if (typeof image.data_base64 !== "string") {
        throw new OpenNanobananaError(
          ERROR_CODES.INVALID_IMAGE,
          "The Chrome extension did not return image data.",
        );
      }

      const mimeType =
        typeof image.mime_type === "string" ? image.mime_type : "image/png";
      if (!/^image\/(png|jpeg|webp)$/i.test(mimeType)) {
        throw new OpenNanobananaError(
          ERROR_CODES.UNSUPPORTED_IMAGE_TYPE,
          `Unsupported generated image type: ${mimeType}`,
        );
      }

      const bytes = extensionFromBase64(image.data_base64);
      try {
        await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
        const temporaryPath = `${resolvedPath}.${process.pid}.tmp`;
        await fs.writeFile(temporaryPath, bytes);
        await fs.rename(temporaryPath, resolvedPath);
      } catch (error) {
        throw new OpenNanobananaError(
          ERROR_CODES.OUTPUT_WRITE_FAILED,
          `Could not write the generated image to ${resolvedPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      const result = {
        ok: true,
        path: resolvedPath,
        mime_type: mimeType,
        bytes: bytes.length,
        width: typeof image.width === "number" ? image.width : null,
        height: typeof image.height === "number" ? image.height : null,
        aspect_ratio,
      };

      log(`Saved ${bytes.length} bytes to ${resolvedPath}`);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      const result = toErrorResult(error);
      const message =
        error instanceof Error ? error.message : String(error);
      log(`Generation failed [${error instanceof OpenNanobananaError ? error.code : ERROR_CODES.INTERNAL_ERROR}]: ${message}`);
      return result;
    }
  },
);

await mcpServer.connect(new StdioServerTransport());

async function shutdown(): Promise<void> {
  rejectPending(new Error("MCP server is shutting down."));
  activeSocket?.destroy();
  await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
  await fs.rm(SOCKET_PATH, { force: true }).catch(() => undefined);
  releaseServerLock();
  process.exit(0);
}

process.once("exit", releaseServerLock);
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
