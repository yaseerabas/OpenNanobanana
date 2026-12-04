import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturePath = path.join(root, "tests", "e2e", "fixtures", "mock-gemini.html");
const contentScriptPath = path.join(root, "extension", "src", "content.js");
const contentScript = await fs.readFile(contentScriptPath, "utf8");
const tempBase = "/tmp/opencode";
await fs.mkdir(tempBase, { recursive: true });
const tempDir = await fs.mkdtemp(
  path.join(tempBase, "opennanobanana-e2e-"),
);

async function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/opt/google/chrome/chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error("Could not find Chrome. Set CHROME_PATH to its executable.");
}

async function createMockPage(browser, params = {}) {
  const page = await browser.newPage();
  const query = new URLSearchParams(params).toString();
  await page.goto(`${pathToFileURL(fixturePath).href}${query ? `?${query}` : ""}`);

  await page.evaluate(() => {
    const originalSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay = 0, ...args) => {
      const adjustedDelay =
        delay > 0 && delay <= 15000 ? Math.min(delay, 100) : delay;
      return originalSetTimeout(callback, adjustedDelay, ...args);
    };

    const originalNow = Date.now.bind(Date);
    const startedAt = originalNow();
    Date.now = () => startedAt + (originalNow() - startedAt) * 20;
  });

  await page.evaluate((source) => {
    let listener;
    const chromeMock = {
      runtime: {
        onMessage: {
          addListener: (callback) => {
            listener = callback;
          },
        },
      },
    };

    new Function("chrome", source)(chromeMock);
    window.__opennanobananaTestListener = listener;
  }, contentScript);

  return page;
}

async function sendRequest(page, request) {
  let timeout;
  try {
    return await Promise.race([
      page.evaluate(
        (generationRequest) =>
          new Promise((resolve, reject) => {
            const returnValue = window.__opennanobananaTestListener(
              {
                type: "OPENNANOBANANA_GENERATE",
                request: generationRequest,
              },
              {},
              resolve,
            );

            if (returnValue !== true) {
              reject(new Error("The content script did not keep the message channel open."));
            }
          }),
        request,
      ),
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error("The content script did not respond within 5 seconds."));
        }, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

const tests = [];
function test(name, run) {
  tests.push({ name, run });
}

test("selects Create images and extracts a generated PNG", async (browser) => {
  const page = await createMockPage(browser);
  try {
    const prompt = "A minimalist moon above a small green plant";
    const response = await sendRequest(page, {
      prompt,
      aspect_ratio: "1:1",
    });

    assert.equal(
      response.ok,
      true,
      response.error ? JSON.stringify(response.error) : undefined,
    );
    assert.equal(response.data.mime_type, "image/png");
    assert.equal(response.data.width, 512);
    assert.equal(response.data.height, 512);

    const bytes = Buffer.from(response.data.data_base64, "base64");
    assert.equal(bytes.subarray(1, 4).toString(), "PNG");

    const state = await page.evaluate(() => ({
      imageModeSelected: window.__imageModeSelected,
      selectedAspectRatio: window.__selectedAspectRatio,
      enteredPrompt: window.__enteredPrompt,
    }));
    assert.equal(state.imageModeSelected, true);
    assert.equal(state.selectedAspectRatio, "1:1");
    assert.equal(state.enteredPrompt, prompt);
  } finally {
    await page.close();
  }
});

test("applies every supported non-square aspect ratio", async (browser) => {
  const page = await createMockPage(browser);
  try {
    for (const aspectRatio of ["9:16", "3:4", "4:3", "16:9"]) {
      try {
        const response = await sendRequest(page, {
          prompt: `A ${aspectRatio} poster`,
          aspect_ratio: aspectRatio,
        });

        assert.equal(
          response.ok,
          true,
          response.error ? JSON.stringify(response.error) : undefined,
        );
        const selectedAspectRatio = await page.evaluate(
          () => window.__selectedAspectRatio,
        );
        assert.equal(selectedAspectRatio, aspectRatio);
      } catch (error) {
        throw new Error(`Aspect ratio ${aspectRatio}: ${error.message}`);
      }
    }
  } finally {
    await page.close();
  }
});

test("works when Gemini removes the aspect-ratio menu after selection", async (browser) => {
  const page = await createMockPage(browser, { menu: "remove" });
  try {
    const response = await sendRequest(page, {
      prompt: "A removed aspect-ratio menu prompt",
      aspect_ratio: "4:3",
    });

    assert.equal(
      response.ok,
      true,
      response.error ? JSON.stringify(response.error) : undefined,
    );
    const selectedAspectRatio = await page.evaluate(
      () => window.__selectedAspectRatio,
    );
    assert.equal(selectedAspectRatio, "4:3");
  } finally {
    await page.close();
  }
});

test("works when Gemini leaves the aspect-ratio panel open", async (browser) => {
  const page = await createMockPage(browser, { menu: "sticky" });
  try {
    const response = await sendRequest(page, {
      prompt: "A sticky aspect-ratio panel prompt",
      aspect_ratio: "3:4",
    });

    assert.equal(
      response.ok,
      true,
      response.error ? JSON.stringify(response.error) : undefined,
    );
    const selectedAspectRatio = await page.evaluate(
      () => window.__selectedAspectRatio,
    );
    assert.equal(selectedAspectRatio, "3:4");
  } finally {
    await page.close();
  }
});

test("supports textarea prompt editors", async (browser) => {
  const page = await createMockPage(browser, { editor: "textarea" });
  try {
    const prompt = "A textarea editor prompt";
    const response = await sendRequest(page, {
      prompt,
      aspect_ratio: "16:9",
    });

    assert.equal(
      response.ok,
      true,
      response.error ? JSON.stringify(response.error) : undefined,
    );
    const enteredPrompt = await page.evaluate(() => window.__enteredPrompt);
    assert.equal(enteredPrompt, prompt);
  } finally {
    await page.close();
  }
});

test("does not treat error-like prompt text as a Gemini error", async (browser) => {
  const page = await createMockPage(browser);
  try {
    const response = await sendRequest(page, {
      prompt: "something went wrong",
      aspect_ratio: "1:1",
    });

    assert.equal(
      response.ok,
      true,
      response.error ? JSON.stringify(response.error) : undefined,
    );
  } finally {
    await page.close();
  }
});

test("returns Gemini rate-limit errors", async (browser) => {
  const page = await createMockPage(browser, { error: "rate-limit" });
  try {
    const response = await sendRequest(page, {
      prompt: "A test image",
      aspect_ratio: "1:1",
    });

    assert.equal(response.ok, false);
    assert.equal(response.error.code, "GEMINI_RATE_LIMITED");
    assert.equal(response.error.retryable, true);
    assert.match(response.error.message, /reached your limit/i);
  } finally {
    await page.close();
  }
});

test("reports Gemini UI drift clearly", async (browser) => {
  const page = await createMockPage(browser, { ui: "missing-send" });
  try {
    const response = await sendRequest(page, {
      prompt: "A test image",
      aspect_ratio: "1:1",
    });

    assert.equal(response.ok, false);
    assert.equal(response.error.code, "GEMINI_UI_CHANGED");
    assert.match(response.error.message, /Send message/);
    assert.match(response.error.message, /UI|failed/i);
  } finally {
    await page.close();
  }
});

test("rejects invalid prompts and aspect ratios", async (browser) => {
  const page = await createMockPage(browser);
  try {
    const emptyPrompt = await sendRequest(page, {
      prompt: "   ",
      aspect_ratio: "1:1",
    });
    assert.equal(emptyPrompt.ok, false);
    assert.equal(emptyPrompt.error.code, "INVALID_REQUEST");
    assert.match(emptyPrompt.error.message, /prompt/i);

    const invalidAspectRatio = await sendRequest(page, {
      prompt: "A test image",
      aspect_ratio: "2:3",
    });
    assert.equal(invalidAspectRatio.ok, false);
    assert.equal(invalidAspectRatio.error.code, "INVALID_REQUEST");
    assert.match(invalidAspectRatio.error.message, /aspect ratio/i);
  } finally {
    await page.close();
  }
});

let browser;
let failures = 0;

try {
  browser = await puppeteer.launch({
    executablePath: await resolveChromePath(),
    headless: true,
    userDataDir: tempDir,
    args: [
      "--disable-dev-shm-usage",
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    ],
  });

  for (const { name, run } of tests) {
    try {
      await run(browser);
      console.log(`✓ ${name}`);
    } catch (error) {
      failures += 1;
      console.error(`✗ ${name}`);
      console.error(error);
    }
  }
} finally {
  await browser?.close();
  await fs.rm(tempDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} E2E test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log(`\n${tests.length} E2E tests passed.`);
}
