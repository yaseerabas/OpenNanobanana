# OpenNanobanana extension

Manifest V3 Chrome extension that automates Gemini's **Create images** interface for the OpenNanobanana MCP server.

See the [root README](../README.md) for installation and usage.

## Build

```bash
npm run build --workspace extension
```

Load `extension/dist/` as an unpacked extension from `chrome://extensions`.

## Package

```bash
npm run package --workspace extension
```

Creates `extension/dist/opennanobanana-extension.zip`.

## Source layout

```text
manifest.json       Extension manifest and stable public key
src/background.js   Native messaging, tab management, request routing
src/content.js      Gemini UI automation and image extraction
scripts/            Build and packaging scripts
dist/               Generated loadable extension
```

The extension ID is derived from the public key in `manifest.json`. Do not change the key unless you also reinstall the native messaging host.
