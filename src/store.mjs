/**
 * Owns the single board file and its atomic write sequence.
 * A write validates the full next document before it replaces the last good file.
 */

import { copyFile, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { BoardError } from "./errors.mjs";
import { migrateBoardDocument, validateBoard } from "./schema.mjs";

/** Serializes board reads and writes against one JSON document. */
export class BoardStore {
  /**
   * Create a board store.
   * @param {string} filePath Board JSON path.
   * @param {{beforeRename?: (temporaryPath: string) => Promise<void>}} [hooks] Test-only fault hook.
   */
  constructor(filePath, hooks = {}) {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
      throw new BoardError("CONFIG_ERROR", 500, "BOARD_DATA_FILE must be a non-empty path.");
    }
    this.filePath = resolve(filePath);
    this.hooks = hooks;
    this.queue = Promise.resolve();
  }

  /**
   * Read and validate the last committed board document.
   * @returns {Promise<Record<string, unknown>>}
   */
  async read() {
    let raw;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      throw new BoardError("BOARD_READ_FAILED", 500, `Could not read the board file at ${this.filePath}.`, {
        cause: error instanceof Error ? error.code : "unknown",
      });
    }

    let board;
    try {
      board = JSON.parse(raw);
    } catch {
      throw new BoardError("BOARD_JSON_INVALID", 500, `The board file at ${this.filePath} is not valid JSON.`);
    }
    const currentBoard = migrateBoardDocument(board);
    validateBoard(currentBoard);
    return currentBoard;
  }

  /**
   * Serialize a mutation, validate its result, and commit it atomically.
   * @param {(board: Record<string, unknown>) => Record<string, unknown>} mutate Pure board mutation.
   * @returns {Promise<Record<string, unknown>>}
   */
  async update(mutate) {
    const operation = this.queue.then(async () => {
      const current = await this.read();
      const next = mutate(structuredClone(current));
      validateBoard(next);
      await this.#write(next);
      return next;
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  /**
   * Write a validated board through a temporary file and atomic rename.
   * @param {Record<string, unknown>} board Fully validated next document.
   */
  async #write(board) {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    const backupPath = `${this.filePath}.bak`;
    const handle = await open(temporaryPath, "wx", 0o600);

    try {
      await handle.writeFile(`${JSON.stringify(board, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      await copyFile(this.filePath, backupPath);
      if (this.hooks.beforeRename) await this.hooks.beforeRename(temporaryPath);
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(temporaryPath).catch(() => undefined);
      throw new BoardError("BOARD_WRITE_FAILED", 500, "The board update failed. The last good board file is unchanged.", {
        cause: error instanceof Error ? error.message : "unknown",
      });
    }
  }
}
