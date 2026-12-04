export type BridgeMessage = Record<string, unknown>;

const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export function encodeFrame(message: BridgeMessage): Buffer {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  if (payload.length > MAX_FRAME_BYTES) {
    throw new Error(
      `Bridge message is too large (${payload.length} bytes; maximum is ${MAX_FRAME_BYTES}).`,
    );
  }

  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export class FrameDecoder {
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  push(chunk: Buffer): BridgeMessage[] {
    this.buffer = this.buffer.length
      ? Buffer.concat([this.buffer, chunk])
      : chunk;

    const messages: BridgeMessage[] = [];

    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length > MAX_FRAME_BYTES) {
        throw new Error(
          `Invalid bridge frame length ${length}; maximum is ${MAX_FRAME_BYTES}.`,
        );
      }

      if (this.buffer.length < length + 4) {
        break;
      }

      const payload = this.buffer.subarray(4, length + 4);
      this.buffer = this.buffer.subarray(length + 4);

      try {
        const parsed: unknown = JSON.parse(payload.toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Bridge frame must contain a JSON object.");
        }
        messages.push(parsed as BridgeMessage);
      } catch (error) {
        throw new Error(
          `Could not parse bridge frame: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return messages;
  }
}

export function log(...parts: unknown[]): void {
  console.error("[opennanobanana]", ...parts);
}
