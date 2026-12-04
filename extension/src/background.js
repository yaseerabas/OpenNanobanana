const NATIVE_HOST_NAME = "com.opennanobanana.bridge";
const GEMINI_URL = "https://gemini.google.com/app";
const GENERATION_TIMEOUT_MS = 240000;
const MAX_PROMPT_LENGTH = 8000;
const ALLOWED_ASPECT_RATIOS = new Set([
  "1:1",
  "9:16",
  "3:4",
  "4:3",
  "16:9",
]);
const ERROR_CODES = {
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
  BRIDGE_ERROR: "BRIDGE_ERROR",
  EXTENSION_ERROR: "EXTENSION_ERROR",
};
const RETRYABLE_CODES = new Set([
  ERROR_CODES.NOT_CONNECTED,
  ERROR_CODES.DISCONNECTED,
  ERROR_CODES.BUSY,
  ERROR_CODES.GEMINI_RATE_LIMITED,
  ERROR_CODES.GEMINI_TIMEOUT,
  ERROR_CODES.IMAGE_DOWNLOAD_FAILED,
  ERROR_CODES.BRIDGE_ERROR,
]);

function classifyLegacyError(message) {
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

function normalizeError(error, fallbackCode = ERROR_CODES.EXTENSION_ERROR) {
  if (error && typeof error === "object") {
    const candidate = error;
    if (typeof candidate.message === "string") {
      const code =
        typeof candidate.code === "string"
          ? candidate.code
          : classifyLegacyError(candidate.message);
      return {
        code,
        message: candidate.message,
        retryable:
          typeof candidate.retryable === "boolean"
            ? candidate.retryable
            : RETRYABLE_CODES.has(code),
      };
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  const code = classifyLegacyError(message);
  return {
    code: code === ERROR_CODES.GEMINI_ERROR ? fallbackCode : code,
    message,
    retryable: RETRYABLE_CODES.has(code),
  };
}

let nativePort = null;
let busy = false;
let reconnectTimer = null;

function updateBadge(text, color = "#d93025") {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({
    title: text ? `OpenNanobanana: ${text}` : "OpenNanobanana",
  });
}

function connectNativeHost() {
  if (nativePort) {
    return;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;

    port.onMessage.addListener((message) => {
      if (message?.type !== "generate_image") {
        return;
      }

      const validRequest =
        Number.isInteger(message.id) &&
        message.id > 0 &&
        typeof message.prompt === "string" &&
        message.prompt.trim().length > 0 &&
        message.prompt.length <= MAX_PROMPT_LENGTH &&
        (message.aspect_ratio === undefined ||
          ALLOWED_ASPECT_RATIOS.has(message.aspect_ratio));

      if (!validRequest) {
        console.error("Ignoring an invalid OpenNanobanana generation request.");
        if (Number.isInteger(message.id) && message.id > 0) {
          try {
            postToNativeHost({
              id: message.id,
              ok: false,
              error: {
                code: ERROR_CODES.INVALID_REQUEST,
                message: "Invalid image generation request.",
                retryable: false,
              },
            });
          } catch {
            // The native host may have disconnected while handling the request.
          }
        }
        return;
      }

      void handleGeneration(message);
    });

    port.onDisconnect.addListener(() => {
      if (nativePort === port) {
        nativePort = null;
      }
      const error = chrome.runtime.lastError;
      if (error) {
        console.error("Native messaging disconnected:", error.message);
        updateBadge("!");
      } else {
        updateBadge("");
      }
      scheduleReconnect();
    });

    updateBadge("");
    console.log("Connected to OpenNanobanana native host.");
  } catch (error) {
    console.error("Could not connect to native host:", error);
    updateBadge("!");
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNativeHost();
  }, 2000);
}

function postToNativeHost(message) {
  if (!nativePort) {
    throw new Error("The native messaging host is not connected.");
  }
  nativePort.postMessage(message);
}

function waitForTabLoad(tab, timeoutMs = 60000) {
  if (tab.status === "complete") {
    return Promise.resolve();
  }

  const tabId = tab.id;
  if (typeof tabId !== "number") {
    return Promise.reject(
      new Error("Chrome did not return a tab ID for Gemini."),
    );
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Timed out waiting for Gemini to load."));
    }, timeoutMs);

    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs
      .get(tabId)
      .then((updatedTab) => {
        if (updatedTab.status === "complete") {
          listener(tabId, { status: "complete" });
        }
      })
      .catch((error) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(
          new Error(
            `Could not check the Gemini tab: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        );
      });
  });
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
  } catch (error) {
    throw new Error(`Could not inject the Gemini automation script: ${error}`);
  }
}

async function sendToContentScript(tabId, request) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      finish(
        reject,
        new Error("The Gemini content script stopped responding."),
      );
    }, GENERATION_TIMEOUT_MS + 30000);

    try {
      chrome.tabs.sendMessage(
        tabId,
        { type: "OPENNANOBANANA_GENERATE", request },
        (response) => {
          const error = chrome.runtime.lastError;
          if (error) {
            finish(
              reject,
              new Error(`Could not talk to the Gemini tab: ${error.message}`),
            );
            return;
          }
          if (!response) {
            finish(
              reject,
              new Error("The Gemini content script returned no response."),
            );
            return;
          }
          finish(resolve, response);
        },
      );
    } catch (error) {
      finish(
        reject,
        new Error(
          `Could not talk to the Gemini tab: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }
  });
}

async function handleGeneration(message) {
  if (busy) {
    postToNativeHost({
      id: message.id,
      ok: false,
      error: {
        code: ERROR_CODES.BUSY,
        message:
          "Another image generation is already in progress. Try again shortly.",
        retryable: true,
      },
    });
    return;
  }

  busy = true;
  let tabId = null;
  let progressInterval = null;

  try {
    const tab = await chrome.tabs.create({
      url: GEMINI_URL,
      active: false,
    });
    tabId = tab.id;
    if (typeof tabId !== "number") {
      throw new Error("Chrome did not return a tab ID for Gemini.");
    }

    await waitForTabLoad(tab);
    await ensureContentScript(tabId);

    progressInterval = setInterval(() => {
      try {
        postToNativeHost({
          id: message.id,
          type: "progress",
          stage: "waiting_for_gemini",
        });
      } catch {
        // The MCP server may have gone away; the content script timeout remains
        // the source of truth for the generation itself.
      }
    }, 10000);

    const response = await sendToContentScript(tabId, {
      id: message.id,
      prompt: message.prompt,
      aspect_ratio: message.aspect_ratio || "1:1",
    });

    postToNativeHost({
      id: message.id,
      ok: response.ok === true,
      ...(response.ok === true
        ? { data: response.data }
        : {
            error:
              response.error ||
              normalizeError(
                "Gemini image generation failed.",
                ERROR_CODES.GEMINI_ERROR,
              ),
          }),
    });

    if (response.ok === true && typeof tabId === "number") {
      await chrome.tabs.remove(tabId).catch(() => undefined);
      tabId = null;
    }
  } catch (error) {
    try {
      postToNativeHost({
        id: message.id,
        ok: false,
        error: normalizeError(error),
      });
    } catch {
      // Nothing else to do if the MCP server disconnected.
    }
    if (typeof tabId === "number") {
      updateBadge("!");
      console.error(`Generation failed; Gemini tab ${tabId} was left open.`);
    }
  } finally {
    if (progressInterval) {
      clearInterval(progressInterval);
    }
    busy = false;
  }
}

chrome.runtime.onStartup.addListener(connectNativeHost);
chrome.runtime.onInstalled.addListener(connectNativeHost);
connectNativeHost();
