import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { SOCKET_PATH, STATE_DIR } from "./config.js";
import { encodeFrame, FrameDecoder, log, type BridgeMessage } from "./protocol.js";

let socket: net.Socket | null = null;
let connecting = false;
let stopped = false;
let reconnectTimer: NodeJS.Timeout | null = null;
let lockPath: string | null = null;
const queuedMessages: BridgeMessage[] = [];

async function acquireSingletonLock(): Promise<void> {
  await fs.promises.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  const candidate = path.join(STATE_DIR, "native-host.lock");
  lockPath = candidate;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await fs.promises.writeFile(candidate, String(process.pid), {
        flag: "wx",
        mode: 0o600,
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }

      const existingPid = Number(
        (await fs.promises.readFile(candidate, "utf8")).trim(),
      );
      if (Number.isInteger(existingPid) && existingPid > 0) {
        try {
          process.kill(existingPid, 0);
          log(`Another native host is already running (PID ${existingPid}).`);
          process.exit(0);
        } catch {
          // Stale lock; remove it and try once more.
        }
      }
      await fs.promises.rm(candidate, { force: true });
    }
  }

  throw new Error("Could not acquire the native host lock.");
}

function releaseSingletonLock(): void {
  if (!lockPath) {
    return;
  }
  try {
    const current = fs.readFileSync(lockPath, "utf8").trim();
    if (current === String(process.pid)) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Best effort.
  }
}

function flushQueuedMessages(): void {
  if (!socket || !socket.writable) {
    return;
  }

  while (queuedMessages.length > 0) {
    const message = queuedMessages.shift();
    if (!message) {
      continue;
    }
    socket.write(encodeFrame(message));
  }
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectToMcp();
  }, 500);
}

async function connectToMcp(): Promise<void> {
  if (stopped || connecting || socket) {
    return;
  }

  connecting = true;

  try {
    if (!fs.existsSync(SOCKET_PATH)) {
      throw new Error(`MCP bridge socket does not exist at ${SOCKET_PATH}`);
    }

    const connected = await new Promise<net.Socket>((resolve, reject) => {
      const candidate = net.createConnection(SOCKET_PATH);
      const timer = setTimeout(() => {
        candidate.destroy();
        reject(new Error("Timed out connecting to the MCP bridge socket."));
      }, 3_000);

      candidate.once("connect", () => {
        clearTimeout(timer);
        resolve(candidate);
      });
      candidate.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    if (stopped) {
      connected.destroy();
      return;
    }

    socket = connected;
    const decoder = new FrameDecoder();

    connected.on("data", (chunk: Buffer) => {
      try {
        for (const message of decoder.push(chunk)) {
          process.stdout.write(encodeFrame(message));
        }
      } catch (error) {
        log(error);
        connected.destroy();
      }
    });

    connected.on("close", () => {
      if (socket === connected) {
        socket = null;
        scheduleReconnect();
      }
    });

    connected.on("error", (error) => {
      log(`MCP bridge connection error: ${error.message}`);
    });

    log("Connected to MCP bridge.");
    process.stdout.write(
      encodeFrame({ type: "bridge_connected", pid: process.pid }),
    );
    flushQueuedMessages();
  } catch (error) {
    if (!stopped) {
      log(
        `Waiting for MCP server: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      scheduleReconnect();
    }
  } finally {
    connecting = false;
  }
}

const stdinDecoder = new FrameDecoder();

process.stdin.on("data", (chunk: Buffer) => {
  try {
    for (const message of stdinDecoder.push(chunk)) {
      if (socket && socket.writable) {
        socket.write(encodeFrame(message));
      } else if (queuedMessages.length < 100) {
        queuedMessages.push(message);
      } else {
        log("Dropping an extension message because the MCP server is offline.");
      }
    }
  } catch (error) {
    log(error);
    process.exit(1);
  }
});

process.stdin.on("end", () => {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  socket?.destroy();
  releaseSingletonLock();
  process.exit(0);
});

process.once("exit", releaseSingletonLock);

await acquireSingletonLock();
process.stdin.resume();
void connectToMcp();
