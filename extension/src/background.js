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
              error: "Invalid image generation request.",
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
    return Promise.reject(new Error("Chrome did not return a tab ID for Gemini."));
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
      error: "Another image generation is already in progress. Try again shortly.",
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
        : { error: response.error || "Gemini image generation failed." }),
    });

    if (response.ok === true && typeof tabId === "number") {
      await chrome.tabs.remove(tabId).catch(() => undefined);
      tabId = null;
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    try {
      postToNativeHost({ id: message.id, ok: false, error: text });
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
