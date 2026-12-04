export const ERROR_CODES = {
  INVALID_REQUEST: "INVALID_REQUEST",
  NOT_CONNECTED: "NOT_CONNECTED",
  DISCONNECTED: "DISCONNECTED",
  BUSY: "BUSY",
  GEMINI_RATE_LIMITED: "GEMINI_RATE_LIMITED",
  GEMINI_TIMEOUT: "GEMINI_TIMEOUT",
  GEMINI_UI_CHANGED: "GEMINI_UI_CHANGED",
  GEMINI_ERROR: "GEMINI_ERROR",
  IMAGE_TOO_LARGE: "IMAGE_TOO_LARGE",
  INVALID_IMAGE: "INVALID_IMAGE",
  UNSUPPORTED_IMAGE_TYPE: "UNSUPPORTED_IMAGE_TYPE",
  IMAGE_DOWNLOAD_FAILED: "IMAGE_DOWNLOAD_FAILED",
  OUTPUT_WRITE_FAILED: "OUTPUT_WRITE_FAILED",
  BRIDGE_ERROR: "BRIDGE_ERROR",
  EXTENSION_ERROR: "EXTENSION_ERROR",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

const RETRYABLE_CODES = new Set<ErrorCode>([
  ERROR_CODES.NOT_CONNECTED,
  ERROR_CODES.DISCONNECTED,
  ERROR_CODES.BUSY,
  ERROR_CODES.GEMINI_RATE_LIMITED,
  ERROR_CODES.GEMINI_TIMEOUT,
  ERROR_CODES.IMAGE_DOWNLOAD_FAILED,
  ERROR_CODES.BRIDGE_ERROR,
]);

export class OpenNanobananaError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, retryable?: boolean) {
    super(message);
    this.name = "OpenNanobananaError";
    this.code = code;
    this.retryable = retryable ?? RETRYABLE_CODES.has(code);
  }
}

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === "string" &&
    Object.values(ERROR_CODES).includes(value as ErrorCode)
  );
}

export function classifyLegacyError(message: string): ErrorCode {
  if (/not connected/i.test(message)) return ERROR_CODES.NOT_CONNECTED;
  if (/disconnected/i.test(message)) return ERROR_CODES.DISCONNECTED;
  if (/another image generation/i.test(message)) return ERROR_CODES.BUSY;
  if (/reached your limit|rate limit/i.test(message)) {
    return ERROR_CODES.GEMINI_RATE_LIMITED;
  }
  if (/timed out|timeout|within \d+ seconds/i.test(message)) {
    return ERROR_CODES.GEMINI_TIMEOUT;
  }
  if (/too large/i.test(message)) return ERROR_CODES.IMAGE_TOO_LARGE;
  if (/unsupported image type/i.test(message)) {
    return ERROR_CODES.UNSUPPORTED_IMAGE_TYPE;
  }
  if (/could not download|http \d+/i.test(message)) {
    return ERROR_CODES.IMAGE_DOWNLOAD_FAILED;
  }
  if (/invalid image|empty image|invalid image payload/i.test(message)) {
    return ERROR_CODES.INVALID_IMAGE;
  }
  if (/invalid .*request|prompt|aspect ratio/i.test(message)) {
    return ERROR_CODES.INVALID_REQUEST;
  }
  if (/could not find|ui changed|stopped responding|inject/i.test(message)) {
    return ERROR_CODES.GEMINI_UI_CHANGED;
  }
  return ERROR_CODES.GEMINI_ERROR;
}

export function normalizeBridgeError(value: unknown): OpenNanobananaError {
  if (value && typeof value === "object") {
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.message === "string") {
      const code = isErrorCode(candidate.code)
        ? candidate.code
        : classifyLegacyError(candidate.message);
      const retryable =
        typeof candidate.retryable === "boolean"
          ? candidate.retryable
          : undefined;
      return new OpenNanobananaError(code, candidate.message, retryable);
    }
  }

  const message = typeof value === "string" ? value : "Gemini image generation failed.";
  return new OpenNanobananaError(classifyLegacyError(message), message);
}

export function toErrorResult(error: unknown) {
  const normalized =
    error instanceof OpenNanobananaError
      ? error
      : new OpenNanobananaError(
          ERROR_CODES.INTERNAL_ERROR,
          error instanceof Error ? error.message : String(error),
        );

  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            error: {
              code: normalized.code,
              message: normalized.message,
              retryable: normalized.retryable,
            },
          },
          null,
          2,
        ),
      },
    ],
  };
}
