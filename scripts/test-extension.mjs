import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = path.join(root, "extension");
const manifest = JSON.parse(
  await fs.readFile(path.join(extensionDir, "manifest.json"), "utf8"),
);

assert.deepEqual(
  [...manifest.permissions].sort(),
  ["nativeMessaging", "scripting"],
  "The extension should request only the permissions it uses.",
);
assert(
  manifest.host_permissions.includes("https://gemini.google.com/*"),
  "Gemini access is required.",
);
assert(
  !manifest.host_permissions.includes("https://*.google.com/*"),
  "The extension should not request access to every Google subdomain.",
);

const contentScript = await fs.readFile(
  path.join(extensionDir, "src", "content.js"),
  "utf8",
);
const listeners = [];
const context = vm.createContext({
  window: {},
  chrome: {
    runtime: {
      onMessage: {
        addListener: (listener) => listeners.push(listener),
      },
    },
  },
  document: {
    getElementById: () => null,
  },
  HTMLElement: class HTMLElement {},
  HTMLTextAreaElement: class HTMLTextAreaElement {},
  HTMLInputElement: class HTMLInputElement {},
  setTimeout,
  clearTimeout,
  console,
});

vm.runInContext(contentScript, context, { filename: "content.js" });
assert.equal(listeners.length, 1, "Expected one runtime message listener.");

async function sendRequest(request) {
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("The content script did not respond."));
    }, 1000);

    const returnValue = listeners[0](
      { type: "OPENNANOBANANA_GENERATE", request },
      {},
      (response) => {
        clearTimeout(timeout);
        resolve(response);
      },
    );

    assert.equal(returnValue, true, "The listener must keep the message channel open.");
  });
}

const emptyPrompt = await sendRequest({ prompt: "   ", aspect_ratio: "1:1" });
assert.equal(emptyPrompt.ok, false);
assert.equal(emptyPrompt.error.code, "INVALID_REQUEST");
assert.match(emptyPrompt.error.message, /prompt/i);
assert.equal(emptyPrompt.error.retryable, false);

const invalidAspectRatio = await sendRequest({
  prompt: "test image",
  aspect_ratio: "2:3",
});
assert.equal(invalidAspectRatio.ok, false);
assert.equal(invalidAspectRatio.error.code, "INVALID_REQUEST");
assert.match(invalidAspectRatio.error.message, /aspect ratio/i);

const backgroundScript = await fs.readFile(
  path.join(extensionDir, "src", "background.js"),
  "utf8",
);
const nativeMessages = [];
let nativeMessageListener;
const nativePort = {
  onMessage: {
    addListener: (listener) => {
      nativeMessageListener = listener;
    },
  },
  onDisconnect: {
    addListener: () => undefined,
  },
  postMessage: (message) => nativeMessages.push(message),
};
const backgroundContext = vm.createContext({
  chrome: {
    action: {
      setBadgeBackgroundColor: () => undefined,
      setBadgeText: () => undefined,
      setTitle: () => undefined,
    },
    runtime: {
      connectNative: () => nativePort,
      onStartup: { addListener: () => undefined },
      onInstalled: { addListener: () => undefined },
      lastError: null,
    },
    tabs: {
      create: () => {
        throw new Error("Invalid requests must not create Gemini tabs.");
      },
    },
  },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  console: {
    log: () => undefined,
    error: () => undefined,
  },
});

vm.runInContext(backgroundScript, backgroundContext, {
  filename: "background.js",
});
assert.equal(typeof nativeMessageListener, "function");
nativeMessageListener({
  type: "generate_image",
  id: 1,
  prompt: "",
  aspect_ratio: "1:1",
});
assert.equal(nativeMessages.length, 1);
assert.equal(nativeMessages[0].ok, false);
assert.equal(nativeMessages[0].error.code, "INVALID_REQUEST");
assert.match(nativeMessages[0].error.message, /invalid/i);

console.log("Extension audit checks passed.");
