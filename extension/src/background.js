const NATIVE_HOST_NAME = "com.opennanobanana.bridge";
const GEMINI_URL = "https://gemini.google.com/app";
const GENERATION_TIMEOUT_MS = 240000;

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
      if (message && message.type === "generate_image") {
        void handleGeneration(message);
      }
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

function waitForTabLoad(tabId, timeoutMs = 60000) {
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
    const timer = setTimeout(() => {
      reject(new Error("The Gemini content script stopped responding."));
    }, GENERATION_TIMEOUT_MS + 30000);

    chrome.tabs.sendMessage(tabId, { type: "OPENNANOBANANA_GENERATE", request }, (response) => {
      clearTimeout(timer);
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(`Could not talk to the Gemini tab: ${error.message}`));
        return;
      }
      if (!response) {
        reject(new Error("The Gemini content script returned no response."));
        return;
      }
      resolve(response);
    });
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

    await waitForTabLoad(tabId);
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
