import os from "node:os";
import path from "node:path";

export const NATIVE_HOST_NAME = "com.opennanobanana.bridge";
export const EXTENSION_NAME = "OpenNanobanana";

const stateHome =
  process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");

export const STATE_DIR = path.join(stateHome, "opennanobanana");
export const SOCKET_PATH = path.join(STATE_DIR, "bridge.sock");
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const DEFAULT_GENERATION_TIMEOUT_MS = 240_000;
