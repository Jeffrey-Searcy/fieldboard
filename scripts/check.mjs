/**
 * Runs deterministic source checks without installing a lint package.
 * It validates JavaScript syntax and the checked-in sample board document.
 */

import { readFile, readdir } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BOARD_SCHEMA_VERSION, migrateBoardDocument, validateBoard } from "../src/schema.mjs";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * Collect files under one directory without following links.
 * @param {string} directory Directory to inspect.
 * @returns {Promise<string[]>}
 */
async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? collectFiles(path) : [path];
  }));
  return nested.flat();
}

/** Run syntax and sample-board schema checks. */
async function main() {
  const runtimeDirectories = ["src", "public", "scripts"].map((name) => resolve(projectRoot, name));
  const runtimeFiles = (await Promise.all(runtimeDirectories.map(collectFiles))).flat();
  const javascriptFiles = runtimeFiles.filter((file) => [".js", ".mjs"].includes(extname(file)));
  for (const file of javascriptFiles) {
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`SYNTAX_INVALID: ${file}\n${result.stderr}`);
  }

  // Validate the checked-in sample board. A fresh clone has no data/board.json
  // (it is gitignored per user), so the sample is the board this check verifies.
  const board = migrateBoardDocument(JSON.parse(await readFile(resolve(projectRoot, "data/board.sample.json"), "utf8")));
  validateBoard(board);

  process.stdout.write(`Checked ${javascriptFiles.length} JavaScript files and board schemaVersion=${BOARD_SCHEMA_VERSION}.\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "CHECK_FAILED"}\n`);
  process.exitCode = 1;
});
