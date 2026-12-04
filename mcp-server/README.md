# OpenNanobanana MCP server

Node.js MCP server and Chrome native messaging host for the OpenNanobanana extension.

See the [root README](../README.md) for installation and usage.

## Build

```bash
npm run build --workspace mcp-server
```

## Run

```bash
npm run start --workspace mcp-server
```

The server exposes the `opennanobanana_generate_image` tool over stdio and listens on a private Unix socket under `~/.local/state/opennanobanana/`.

## Source layout

```text
src/config.ts       Paths, limits, and native host name
src/protocol.ts     Length-prefixed JSON framing
src/mcp-server.ts   MCP stdio server, Unix socket bridge, image file writing
src/native-host.ts  Chrome native messaging process
native-host.sh      Development wrapper
dist/               Generated JavaScript
```

The root installer generates `mcp-server/native-host.generated.sh` with absolute Node and server paths for Chrome to launch.
