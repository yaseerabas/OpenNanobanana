(() => {
  if (window.__openNanobananaLoaded) {
    return;
  }
  window.__openNanobananaLoaded = true;

  const GENERATION_TIMEOUT_MS = 240000;
  const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
  const MAX_PROMPT_LENGTH = 8000;
  const ALLOWED_ASPECT_RATIOS = ["1:1", "9:16", "3:4", "4:3", "16:9"];
  const ERROR_CODES = {
    INVALID_REQUEST: "INVALID_REQUEST",
    GEMINI_UI_CHANGED: "GEMINI_UI_CHANGED",
    GEMINI_TIMEOUT: "GEMINI_TIMEOUT",
    GEMINI_RATE_LIMITED: "GEMINI_RATE_LIMITED",
    GEMINI_ERROR: "GEMINI_ERROR",
    IMAGE_TOO_LARGE: "IMAGE_TOO_LARGE",
    INVALID_IMAGE: "INVALID_IMAGE",
    UNSUPPORTED_IMAGE_TYPE: "UNSUPPORTED_IMAGE_TYPE",
    IMAGE_DOWNLOAD_FAILED: "IMAGE_DOWNLOAD_FAILED",
  };

  class OpenNanobananaError extends Error {
    constructor(code, message, retryable = false) {
      super(message);
      this.name = "OpenNanobananaError";
      this.code = code;
      this.retryable = retryable;
    }
  }

  function normalizeError(error) {
    if (error instanceof OpenNanobananaError) {
      return {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      };
    }
    return {
      code: ERROR_CODES.GEMINI_ERROR,
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    };
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isVisible(element) {
    if (!element || !(element instanceof HTMLElement)) {
      return false;
    }
    if (element.hidden || element.getAttribute("aria-hidden") === "true") {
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
    const ariaLabel = element?.getAttribute("aria-label");
    const labelledBy = (element?.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent || "")
      .filter(Boolean)
      .join(" ");
    const isEditor =
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement ||
      element?.isContentEditable === true;
    const value = isEditor
      ? element instanceof HTMLTextAreaElement ||
        element instanceof HTMLInputElement
        ? element.value
        : textOf(element)
      : "";

    if (isEditor) {
      return [ariaLabel, labelledBy, value]
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    }

    return (
      ariaLabel ||
      labelledBy ||
      textOf(element) ||
      element?.getAttribute("title") ||
      ""
    )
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
      throw new OpenNanobananaError(
        ERROR_CODES.GEMINI_UI_CHANGED,
        "Could not find the Gemini control to click.",
      );
    }
    if (
      ("disabled" in element && element.disabled) ||
      element.getAttribute("aria-disabled") === "true"
    ) {
      throw new OpenNanobananaError(
        ERROR_CODES.GEMINI_UI_CHANGED,
        "The Gemini control is disabled.",
      );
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

    throw new OpenNanobananaError(
      ERROR_CODES.GEMINI_UI_CHANGED,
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
      findByText("button", "Aspect ratio");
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
    if (!ALLOWED_ASPECT_RATIOS.includes(aspectRatio)) {
      throw new OpenNanobananaError(
        ERROR_CODES.INVALID_REQUEST,
        `Unsupported aspect ratio: ${aspectRatio}`,
      );
    }

    const button = await waitFor(
      () => findByText('button, [role="button"]', "Aspect ratio"),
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
      () => {
        const currentButton = findByText(
          'button, [role="button"]',
          "Aspect ratio",
        );
        const label =
          currentButton?.getAttribute("aria-label") ||
          accessibleText(currentButton);
        return label.includes(aspectRatio);
      },
      5000,
      "the aspect-ratio selection",
    );
  }

  function findPromptBox() {
    const candidates = [
      ...document.querySelectorAll(
        'textarea[aria-label*="prompt" i], [contenteditable="true"][role="textbox"], div.ql-editor[contenteditable="true"]',
      ),
    ];
    return (
      candidates.find(isVisible) ||
      findByText('[role="textbox"]', "Enter a prompt")
    );
  }

  function setNativeTextValue(element, value) {
    if (element instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      if (setter) {
        setter.call(element, value);
      } else {
        element.value = value;
      }
      return;
    }

    if (element instanceof HTMLInputElement) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      if (setter) {
        setter.call(element, value);
      } else {
        element.value = value;
      }
      return;
    }

    element.textContent = value;
  }

  async function enterPrompt(prompt) {
    const editor = await waitFor(
      findPromptBox,
      15000,
      'the Gemini prompt textbox',
    );
    const expectedText = prompt.slice(0, 40).toLowerCase();

    editor.focus();
    document.execCommand("selectAll", false);
    document.execCommand("delete", false);
    const inserted = document.execCommand("insertText", false, prompt);

    if (!inserted || !accessibleText(editor).toLowerCase().includes(expectedText)) {
      setNativeTextValue(editor, prompt);
      editor.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: prompt,
        }),
      );
      editor.dispatchEvent(new Event("change", { bubbles: true }));
    }

    await waitFor(
      () => accessibleText(editor).toLowerCase().includes(expectedText),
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

  function findVisibleError(prompt = "") {
    const normalizedBody = (document.body?.innerText || "")
      .replace(/\s+/g, " ")
      .toLowerCase();
    const normalizedPrompt = prompt.replace(/\s+/g, " ").trim().toLowerCase();
    const bodyText = normalizedPrompt
      ? normalizedBody.split(normalizedPrompt).join(" ")
      : normalizedBody;
    const knownErrors = [
      {
        text: "something went wrong",
        code: ERROR_CODES.GEMINI_ERROR,
        retryable: true,
      },
      {
        text: "you've reached your limit",
        code: ERROR_CODES.GEMINI_RATE_LIMITED,
        retryable: true,
      },
      {
        text: "you’ve reached your limit",
        code: ERROR_CODES.GEMINI_RATE_LIMITED,
        retryable: true,
      },
      {
        text: "rate limit",
        code: ERROR_CODES.GEMINI_RATE_LIMITED,
        retryable: true,
      },
      {
        text: "unable to generate",
        code: ERROR_CODES.GEMINI_ERROR,
        retryable: true,
      },
      {
        text: "can't generate images",
        code: ERROR_CODES.GEMINI_ERROR,
        retryable: false,
      },
      {
        text: "cannot generate images",
        code: ERROR_CODES.GEMINI_ERROR,
        retryable: false,
      },
      {
        text: "try again later",
        code: ERROR_CODES.GEMINI_ERROR,
        retryable: true,
      },
    ];
    return (
      knownErrors.find((error) => bodyText.includes(error.text)) || null
    );
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== "string") {
          reject(
            new OpenNanobananaError(
              ERROR_CODES.INVALID_IMAGE,
              "Could not read the generated image.",
            ),
          );
          return;
        }
        resolve(result);
      };
      reader.onerror = () =>
        reject(
          new OpenNanobananaError(
            ERROR_CODES.INVALID_IMAGE,
            "Could not read the generated image.",
          ),
        );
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
        throw new OpenNanobananaError(
          ERROR_CODES.INVALID_IMAGE,
          "Could not create a canvas context.",
        );
      }
      context.drawImage(image, 0, 0);
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await fetch(source, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new OpenNanobananaError(
            ERROR_CODES.IMAGE_DOWNLOAD_FAILED,
            `Could not download the generated image (HTTP ${response.status}).`,
            true,
          );
        }
        const blob = await response.blob();
        if (!/^image\/(png|jpeg|webp)$/i.test(blob.type)) {
          throw new OpenNanobananaError(
            ERROR_CODES.UNSUPPORTED_IMAGE_TYPE,
            `Gemini returned an unsupported image type: ${blob.type || "unknown"}`,
          );
        }
        if (blob.size > MAX_IMAGE_BYTES) {
          throw new OpenNanobananaError(
            ERROR_CODES.IMAGE_TOO_LARGE,
            `Generated image is too large (${blob.size} bytes).`,
          );
        }
        dataUrl = await blobToBase64(blob);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new OpenNanobananaError(
            ERROR_CODES.IMAGE_DOWNLOAD_FAILED,
            "Timed out downloading the generated image.",
            true,
          );
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    const comma = dataUrl.indexOf(",");
    if (comma === -1 || !dataUrl.startsWith("data:image/")) {
      throw new OpenNanobananaError(
        ERROR_CODES.INVALID_IMAGE,
        "Could not encode the generated image.",
      );
    }

    const mimeType = dataUrl.slice(5, comma).split(";")[0];
    const base64 = dataUrl.slice(comma + 1);
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    const approximateBytes = Math.floor((base64.length * 3) / 4) - padding;
    if (approximateBytes > MAX_IMAGE_BYTES) {
      throw new OpenNanobananaError(
        ERROR_CODES.IMAGE_TOO_LARGE,
        "Generated image is too large to transfer.",
      );
    }

    return {
      data_base64: base64,
      mime_type: mimeType,
      width: image.naturalWidth,
      height: image.naturalHeight,
      source_url: source.startsWith("blob:") ? null : source,
    };
  }

  function isPermanentImageError(error) {
    return (
      error instanceof Error &&
      /too large|unsupported image type|invalid image payload|empty image payload|could not encode|could not create a canvas context/i.test(
        error.message,
      )
    );
  }

  async function waitForGeneratedImage(previousSources, prompt) {
    const deadline = Date.now() + GENERATION_TIMEOUT_MS;

    while (Date.now() < deadline) {
      const error = findVisibleError(prompt);
      if (error) {
        throw new OpenNanobananaError(
          error.code,
          `Gemini reported an error: "${error.text}". Open the Gemini tab for details or try again later.`,
          error.retryable,
        );
      }

      for (const image of collectCandidateImages(previousSources)) {
        if (!image.complete) {
          continue;
        }
        try {
          return await imageToPayload(image);
        } catch (imageError) {
          if (
            imageError instanceof Error &&
            (imageError.message.includes("HTTP") ||
              isPermanentImageError(imageError))
          ) {
            throw imageError;
          }
        }
      }

      await sleep(500);
    }

    throw new OpenNanobananaError(
      ERROR_CODES.GEMINI_TIMEOUT,
      "Gemini did not produce an image before the timeout. The Gemini tab was left open for inspection.",
      true,
    );
  }

  function validateRequest(request) {
    if (
      !request ||
      typeof request.prompt !== "string" ||
      request.prompt.trim().length === 0
    ) {
      throw new OpenNanobananaError(
        ERROR_CODES.INVALID_REQUEST,
        "Image prompt must be a non-empty string.",
      );
    }
    if (request.prompt.length > MAX_PROMPT_LENGTH) {
      throw new OpenNanobananaError(
        ERROR_CODES.INVALID_REQUEST,
        `Image prompt must be ${MAX_PROMPT_LENGTH} characters or fewer.`,
      );
    }

    const aspectRatio = request.aspect_ratio || "1:1";
    if (!ALLOWED_ASPECT_RATIOS.includes(aspectRatio)) {
      throw new OpenNanobananaError(
        ERROR_CODES.INVALID_REQUEST,
        `Unsupported aspect ratio: ${aspectRatio}`,
      );
    }

    return {
      prompt: request.prompt,
      aspect_ratio: aspectRatio,
    };
  }

  async function generateImage(request) {
    const validated = validateRequest(request);
    await ensureImageMode();
    await setAspectRatio(validated.aspect_ratio);

    const previousSources = new Set(
      [...document.querySelectorAll("img")].map(
        (image) => image.currentSrc || image.src,
      ),
    );

    await enterPrompt(validated.prompt);
    await submitPrompt();
    return await waitForGeneratedImage(previousSources, validated.prompt);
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
          error: normalizeError(error),
        }),
      );

    return true;
  });
})();
