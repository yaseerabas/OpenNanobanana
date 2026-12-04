import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = path.join(root, "extension", "dist");
const profilePath = path.resolve(
  process.env.OPENNANOBANANA_CHROME_PROFILE ||
    path.join(os.homedir(), ".cache", "opennanobanana", "chrome-profile"),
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

const executablePath = await resolveChromePath();
await fs.mkdir(profilePath, { recursive: true });

console.warn(
  "This launcher is a development helper. Normal users should load extension/dist/ from chrome://extensions in their existing Chrome profile.",
);

const browser = await puppeteer.launch({
  executablePath,
  userDataDir: profilePath,
  headless: false,
  enableExtensions: true,
  defaultViewport: null,
  ignoreDefaultArgs: ["--password-store=basic"],
  args: [
    "--no-first-run",
    "--no-default-browser-check",
    "--enable-unsafe-extension-debugging",
  ],
});

const extension = await browser.installExtension(extensionPath);
console.log(`Loaded extension: ${extension.name} (${extension.id})`);

const pages = await browser.pages();
const page = pages.find((candidate) =>
  candidate.url().includes("gemini.google.com"),
);
if (page) {
  await page.bringToFront();
} else {
  const geminiPage = await browser.newPage();
  await geminiPage.goto("https://gemini.google.com/app", {
    waitUntil: "domcontentloaded",
  });
}

const activePage =
  pages.find((candidate) => candidate.url().includes("gemini.google.com")) ||
  (await browser.pages()).at(-1);
if (activePage) {
  await extension.triggerAction(activePage);
}

console.log("Development browser is ready.");
console.log(`Profile: ${profilePath}`);
console.log("Keep this process running while using the MCP.");

browser.on("disconnected", () => {
  process.exit(0);
});
