/**
 * Starts the production or development board process from explicit environment settings.
 * Missing settings stop startup with a clear configuration error.
 */

import { resolve } from "node:path";
import { BoardError } from "./errors.mjs";
import { createBoardServer } from "./server.mjs";
import { BoardStore } from "./store.mjs";

/**
 * Read one required environment setting.
 * @param {string} name Environment variable name.
 * @returns {string}
 */
function requireEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BoardError("CONFIG_ERROR", 500, `${name} is required.`);
  }
  return value;
}

/**
 * Parse and validate the configured TCP port.
 * @param {string} raw Raw environment value.
 * @returns {number}
 */
function parsePort(raw) {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new BoardError("CONFIG_ERROR", 500, "BOARD_PORT must be an integer from 1024 through 65535.");
  }
  return port;
}

/**
 * Start the listener and log only its non-secret address.
 */
async function main() {
  const host = requireEnvironment("BOARD_HOST");
  if (!["127.0.0.1", "0.0.0.0"].includes(host)) {
    throw new BoardError("CONFIG_ERROR", 500, "BOARD_HOST must be 127.0.0.1 or 0.0.0.0.");
  }
  const port = parsePort(requireEnvironment("BOARD_PORT"));
  const dataFile = resolve(requireEnvironment("BOARD_DATA_FILE"));
  const assetDirectory = resolve(requireEnvironment("BOARD_ASSET_DIR"));
  const store = new BoardStore(dataFile);
  await store.read();
  const server = createBoardServer({ store, assetDirectory });
  server.listen(port, host, () => {
    process.stdout.write(`Fieldboard listening at http://${host}:${port}\n`);
  });
}

main().catch((error) => {
  const code = error instanceof BoardError ? error.code : "STARTUP_FAILED";
  const message = error instanceof Error ? error.message : "The board could not start.";
  process.stderr.write(`${code}: ${message}\n`);
  process.exitCode = 1;
});
