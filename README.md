<p align="center">
  <img src="OpenNanobanana.jpg" alt="OpenNanobanana logo" width="420">
</p>

<h1 align="center">OpenNanobanana</h1>

<p align="center">
  Generate images from your coding agent through your own logged-in Gemini session.<br>
  No Gemini API key. No hosted proxy. Your Chrome profile stays in control.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white" alt="Chrome MV3">
  <img src="https://img.shields.io/badge/MCP-compatible-111827" alt="MCP compatible">
</p>

---

## What it does

OpenNanobanana connects a local MCP agent to Google Gemini through a Chrome extension. Each request opens a fresh Gemini tab, selects **Create images**, submits your prompt, waits for the result, and saves the generated image to the path you choose.

It is useful for generating website heroes, illustrations, icons, mockups, and other visual assets without leaving your agent workflow.

## Features

- Uses your existing Google account and Gemini access
- Generates one image per MCP call
- Supports `1:1`, `9:16`, `3:4`, `4:3`, and `16:9` aspect ratios
- Saves images to an agent-specified path
- Uses a fresh Gemini chat for every generation
- Returns clear errors for Gemini failures, UI changes, disconnections, and timeouts
- Uses a private local Unix socket with no TCP port or hosted service
- Works with any Chrome profile you choose

## How it works

```text
MCP client
    |
    | stdio
    v
MCP server ---- private Unix socket ---- native host ---- Chrome extension
    |                                                      |
    |                                                      v
    +---------------- writes image <----------------- Gemini UI
```

The extension reads the generated image through a canvas, which avoids Gemini's Content Security Policy restrictions on `blob:` URLs. The MCP server then writes the file atomically.

## Requirements

- Linux
- Node.js 20 or newer
- Google Chrome stable
- A Google account with access to Gemini image generation

## Installation

### 1. Clone and build

```bash
git clone https://github.com/yaseerabas/OpenNanobanana.git
cd OpenNanobanana
npm install
npm run build
```

### 2. Install the native messaging host

For OpenCode:

```bash
npm run install:host -- --opencode
```

By default, the installer uses the standard Linux Chrome user data directory:

```text
~/.config/google-chrome
```

If you use a custom Chrome user data directory, pass it explicitly:

```bash
npm run install:host -- --profile "/path/to/chrome-user-data" --opencode
```

The `--profile` value must be the Chrome **user data directory** containing `Local State`, not an individual `Default` or `Profile 1` subfolder.

The installer registers the native host for the extension ID derived from `extension/manifest.json` and adds an `opennanobanana` MCP server to `~/.config/opencode/opencode.json`.

For another MCP client, print a generic configuration instead:

```bash
npm run install:host -- --print-config
```

### 3. Load the extension

1. Open `chrome://extensions` in the Chrome profile you want to use.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `extension/dist/` directory from this project.
5. Keep Chrome open while using the MCP.

The native messaging manifest is installed at the Chrome user-data-directory level, so it works with all profiles under that Chrome installation.

To create a distributable extension archive:

```bash
npm run package:extension
```

This writes `extension/dist/opennanobanana-extension.zip`. Unzip it before choosing **Load unpacked**.

### 4. Verify

Run the diagnostic command:

```bash
npm run doctor
```

It checks Node, Chrome, extension and MCP builds, the native-host manifest, bridge socket permissions, and OpenCode registration.

For OpenCode, also run:

```bash
opencode mcp list
```

Expected:

```text
✓ opennanobanana  connected
```

No special Chrome launcher is required.

## MCP tool

### `opennanobanana_generate_image`

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `prompt` | string | yes | Image description, up to 8,000 characters. |
| `output_path` | string | yes | Absolute path or path relative to the MCP server working directory. |
| `aspect_ratio` | `1:1`, `9:16`, `3:4`, `4:3`, `16:9` | no | Defaults to `1:1`. |

Example request:

```json
{
  "prompt": "A minimalist illustration of a blue crescent moon above a small green plant, clean vector style, plain cream background, no text",
  "output_path": "./output/moon-plant.png",
  "aspect_ratio": "1:1"
}
```

Successful result:

```json
{
  "ok": true,
  "path": "/absolute/path/to/output/moon-plant.png",
  "mime_type": "image/png",
  "bytes": 181075,
  "width": 1024,
  "height": 1024,
  "aspect_ratio": "1:1"
}
```

### Errors

Failures return a structured error object:

```json
{
  "ok": false,
  "error": {
    "code": "GEMINI_RATE_LIMITED",
    "message": "You've reached your limit.",
    "retryable": true
  }
}
```

| Code | Meaning |
| --- | --- |
| `INVALID_REQUEST` | Invalid prompt or aspect ratio. |
| `NOT_CONNECTED` | The Chrome extension is not connected. |
| `DISCONNECTED` | The extension disconnected during generation. |
| `BUSY` | Another generation is already running. |
| `GEMINI_RATE_LIMITED` | Gemini rate limit or quota error. |
| `GEMINI_TIMEOUT` | Gemini did not finish in time. |
| `GEMINI_UI_CHANGED` | A Gemini control or page structure changed. |
| `GEMINI_ERROR` | Gemini returned a general generation error. |
| `IMAGE_TOO_LARGE` | The generated image exceeds 32 MiB. |
| `INVALID_IMAGE` | The image payload was missing or invalid. |
| `UNSUPPORTED_IMAGE_TYPE` | The image was not PNG, JPEG, or WebP. |
| `IMAGE_DOWNLOAD_FAILED` | The generated image could not be downloaded. |
| `OUTPUT_WRITE_FAILED` | The image could not be written to `output_path`. |
| `BRIDGE_ERROR` | The extension bridge returned an invalid response. |
| `EXTENSION_ERROR` | An unexpected extension error occurred. |
| `INTERNAL_ERROR` | An unexpected MCP server error occurred. |

`retryable` indicates whether retrying later may help. OpenNanobanana does not retry automatically.

## Behavior and limits

- One image is generated per MCP call.
- A fresh Gemini tab is used for every generation.
- The extension explicitly selects Gemini's **Create images** mode.
- Failed generation tabs are left open for inspection.
- Gemini errors, rate limits, UI changes, disconnections, and timeouts are reported without silent retries.
- Generation timeout: 240 seconds.
- Maximum image size: 32 MiB.

## Security

- Native messaging is restricted to the extension ID derived from the public key in `extension/manifest.json`.
- The MCP bridge uses a Unix socket with mode `0600` under `~/.local/state/opennanobanana/`.
- The bridge does not expose a TCP port.
- The extension only requests access to Gemini and Google image/CDN hosts.
- Image prompts and generated content pass through Google's Gemini service using your logged-in session.

## Troubleshooting

Start with the diagnostic command:

```bash
npm run doctor
```

For a custom Chrome profile:

```bash
npm run doctor -- --profile "/path/to/chrome-user-data"
```

Use `--json` for machine-readable output.

### `The OpenNanobanana Chrome extension is not connected`

Make sure:

1. The extension is loaded and enabled in the Chrome profile you are using.
2. Chrome is open.
3. The native messaging host was installed for the same Chrome user data directory.

Re-run the installer if the project moved:

```bash
npm run install:host -- --opencode
```

If you use multiple OpenCode sessions or windows, restart the older sessions. Only one OpenNanobanana MCP server can own the bridge socket; duplicate servers now exit with a clear singleton-lock error instead of stealing the socket.

### `Specified native messaging host not found`

Re-run the installer with the correct Chrome user data directory:

```bash
npm run install:host -- --profile "/path/to/chrome-user-data" --opencode
```

Then reload the extension from `chrome://extensions`.

### Gemini UI changed

The DOM automation lives in:

```text
extension/src/content.js
```

Update the selectors and accessible-name checks there, run `npm run build`, and reload the extension.

### Generation fails or hangs

- Check the Gemini tab left open by the extension.
- Gemini rate limits and temporary upstream errors are reported without silent retries.
- The current timeout is 240 seconds.
- Generated images are limited to 32 MiB.

## Development

```bash
npm run build
npm test
```

`test:bridge` runs an isolated MCP/socket smoke test and does not touch the real bridge socket. `test:extension` checks the extension permission surface and content-script request validation. `test:doctor` verifies the diagnostic command against temporary installations.

Run the browser E2E suite against a deterministic mock Gemini page:

```bash
npm run test:e2e
```

It requires Google Chrome and exercises image-mode selection, aspect ratios, prompt entry, canvas extraction, Gemini errors, UI drift, and request validation.

Run the full extension → native host → MCP server chain against a local mock Gemini page:

```bash
npm run test:e2e:chain
```

This test launches a temporary headful Chrome profile because Chrome extensions are not reliable in headless mode. It uses a temporary native-host manifest and does not touch your normal Chrome profile or Google account.

An optional development browser launcher is available:

```bash
npm run dev:browser
```

It creates a separate profile under `~/.cache/opennanobanana/` and loads the unpacked extension through Puppeteer. Normal users do not need this command.

## Project layout

```text
extension/          Independent Chrome extension package
  src/              Extension source
  dist/             Built loadable extension
mcp-server/         Independent MCP server package
  src/              MCP server, native host, and protocol source
  dist/             Built JavaScript
scripts/            Installer, doctor, dev browser launcher, and tests
OpenNanobanana.jpg   Project logo
package.json        npm workspace commands
```
