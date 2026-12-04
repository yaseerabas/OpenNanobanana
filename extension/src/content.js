(() => {
  if (window.__openNanobananaLoaded) {
    return;
  }
  window.__openNanobananaLoaded = true;

  const GENERATION_TIMEOUT_MS = 240000;
  const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isVisible(element) {
    if (!element || !(element instanceof HTMLElement)) {
      return false;
    }
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 &&
      rect.width > 0 &&
      rect.height > 0
    );
  }

  function textOf(element) {
    return (element?.innerText || element?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function accessibleText(element) {
    return [
      element?.getAttribute("aria-label"),
      element?.getAttribute("title"),
      textOf(element),
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findByText(selector, expected, exact = false) {
    const needle = expected.toLowerCase();
    return [...document.querySelectorAll(selector)].find((element) => {
      if (!isVisible(element)) {
        return false;
      }
      const text = accessibleText(element).toLowerCase();
      return exact ? text === needle : text.includes(needle);
    });
  }

  function click(element) {
    if (!element) {
      throw new Error("Could not find the Gemini control to click.");
    }
    element.scrollIntoView({ block: "center", inline: "center" });
    element.click();
  }

  async function waitFor(predicate, timeoutMs, description) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;

    while (Date.now() < deadline) {
      try {
        const value = predicate();
        if (value) {
          return value;
        }
      } catch (error) {
        lastError = error;
      }
      await sleep(250);
    }

    throw new Error(
      `Timed out waiting for ${description}.${
        lastError ? ` ${lastError.message}` : ""
      } Gemini may have changed its UI or the request may have failed.`,
    );
  }

  async function ensureImageMode() {
    await waitFor(
      () => findPromptBox() || findByText('button, [role="button"]', "Upload & tools"),
      15000,
      "the Gemini composer",
    );

    const alreadyActive =
      findByText("h1, h2", "Create images", true) ||
      findByText("button", "Aspect ratio", true);
    if (alreadyActive) {
      return;
    }

    const toolsButton = await waitFor(
      () => findByText('button, [role="button"]', "Upload & tools"),
      15000,
      'the "Upload & tools" button',
    );
    click(toolsButton);

    const createImageItem = await waitFor(
      () => findByText('[role="menuitem"], [role="menuitemcheckbox"]', "Create image"),
      10000,
      'the "Create image" menu item',
    );
    click(createImageItem);

    await waitFor(
      () =>
        findByText("h1, h2", "Create images", true) ||
        findByText("button", "Aspect ratio", true),
      15000,
      "Gemini image mode",
    );
  }

  async function setAspectRatio(aspectRatio) {
    const allowed = ["1:1", "9:16", "3:4", "4:3", "16:9"];
    if (!allowed.includes(aspectRatio)) {
      throw new Error(`Unsupported aspect ratio: ${aspectRatio}`);
    }

    const button = await waitFor(
      () => findByText('button, [role="button"]', "Aspect ratio", true),
      10000,
      'the "Aspect ratio" button',
    );
    click(button);

    const option = await waitFor(
      () =>
        [...document.querySelectorAll('[role="menuitemradio"]')].find(
          (element) => isVisible(element) && textOf(element) === aspectRatio,
        ),
      10000,
      `the ${aspectRatio} aspect-ratio option`,
    );

    click(option);

    await waitFor(
      () => !findByText('[role="dialog"]', "Aspect ratio"),
      5000,
      "the aspect-ratio dialog to close",
    );
  }

  function findPromptBox() {
    return (
      document.querySelector(
        'textarea[aria-label*="prompt" i], [contenteditable="true"][role="textbox"], div.ql-editor[contenteditable="true"]',
      ) || findByText('[role="textbox"]', "Enter a prompt")
    );
  }

  async function enterPrompt(prompt) {
    const editor = await waitFor(
      findPromptBox,
      15000,
      'the Gemini prompt textbox',
    );

    editor.focus();
    document.execCommand("selectAll", false);
    document.execCommand("delete", false);
    const inserted = document.execCommand("insertText", false, prompt);

    if (!inserted || !accessibleText(editor).toLowerCase().includes(prompt.slice(0, 40).toLowerCase())) {
      if (editor instanceof HTMLTextAreaElement) {
        editor.value = prompt;
      } else {
        editor.textContent = prompt;
      }
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
    }

    await waitFor(
      () => accessibleText(editor).toLowerCase().includes(prompt.slice(0, 40).toLowerCase()),
      5000,
      "the prompt to be entered",
    );
  }

  async function submitPrompt() {
    const sendButton = await waitFor(
      () => findByText('button, [role="button"]', "Send message"),
      10000,
      'the "Send message" button',
    );
    click(sendButton);
  }

  function collectCandidateImages(previousSources) {
    return [...document.querySelectorAll("img")]
      .filter((image) => {
        if (!isVisible(image)) {
          return false;
        }
        const source = image.currentSrc || image.src;
        if (!source || previousSources.has(source)) {
          return false;
        }
        if (image.naturalWidth < 256 || image.naturalHeight < 256) {
          return false;
        }
        const alt = (image.alt || "").toLowerCase();
        if (alt.includes("avatar") || alt.includes("profile")) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight);
  }

  function findVisibleError() {
    const bodyText = (document.body?.innerText || "").toLowerCase();
    const knownErrors = [
      "something went wrong",
      "you've reached your limit",
      "you’ve reached your limit",
      "rate limit",
      "unable to generate",
      "can't generate images",
      "cannot generate images",
      "try again later",
    ];
    return knownErrors.find((message) => bodyText.includes(message)) || null;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== "string") {
          reject(new Error("Could not read the generated image."));
          return;
        }
        resolve(result);
      };
      reader.onerror = () => reject(new Error("Could not read the generated image."));
      reader.readAsDataURL(blob);
    });
  }

  async function imageToPayload(image) {
    const source = image.currentSrc || image.src;
    let dataUrl;

    try {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Could not create a canvas context.");
      }
      context.drawImage(image, 0, 0);
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      const response = await fetch(source, { credentials: "include" });
      if (!response.ok) {
        throw new Error(
          `Could not download the generated image (HTTP ${response.status}).`,
        );
      }
      const blob = await response.blob();
      if (!/^image\/(png|jpeg|webp)$/i.test(blob.type)) {
        throw new Error(
          `Gemini returned an unsupported image type: ${blob.type || "unknown"}`,
        );
      }
      if (blob.size > MAX_IMAGE_BYTES) {
        throw new Error(`Generated image is too large (${blob.size} bytes).`);
      }
      dataUrl = await blobToBase64(blob);
    }

    const comma = dataUrl.indexOf(",");
    if (comma === -1 || !dataUrl.startsWith("data:image/")) {
      throw new Error("Could not encode the generated image.");
    }

    const mimeType = dataUrl.slice(5, comma).split(";")[0];
    const base64 = dataUrl.slice(comma + 1);
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    const approximateBytes = Math.floor((base64.length * 3) / 4) - padding;
    if (approximateBytes > MAX_IMAGE_BYTES) {
      throw new Error("Generated image is too large to transfer.");
    }

    return {
      data_base64: base64,
      mime_type: mimeType,
      width: image.naturalWidth,
      height: image.naturalHeight,
      source_url: source.startsWith("blob:") ? null : source,
    };
  }

  async function waitForGeneratedImage(previousSources) {
    const deadline = Date.now() + GENERATION_TIMEOUT_MS;

    while (Date.now() < deadline) {
      const error = findVisibleError();
      if (error) {
        throw new Error(
          `Gemini reported an error: "${error}". Open the Gemini tab for details or try again later.`,
        );
      }

      const image = collectCandidateImages(previousSources)[0];
      if (image && image.complete) {
        try {
          return await imageToPayload(image);
        } catch (fetchError) {
          if (fetchError instanceof Error && fetchError.message.includes("HTTP")) {
            throw fetchError;
          }
        }
      }

      await sleep(500);
    }

    throw new Error(
      "Gemini did not produce an image before the timeout. The Gemini tab was left open for inspection.",
    );
  }

  async function generateImage(request) {
    await ensureImageMode();
    await setAspectRatio(request.aspect_ratio || "1:1");

    const previousSources = new Set(
      [...document.querySelectorAll("img")].map((image) => image.currentSrc || image.src),
    );

    await enterPrompt(request.prompt);
    await submitPrompt();
    return await waitForGeneratedImage(previousSources);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "OPENNANOBANANA_GENERATE") {
      return false;
    }

    generateImage(message.request)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    return true;
  });
})();
