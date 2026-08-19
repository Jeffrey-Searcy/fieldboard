/**
 * Exposes the board domain through a small JSON API and serves browser assets.
 * The server binds only to the configured host; production uses loopback for Tailscale Serve.
 */

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer as createNodeServer } from "node:http";
import { randomUUID } from "node:crypto";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addProgress, addProof, addSupervisorGameScore, addSupervisorNote, buildDailyUpdate, createProject, createTask, patchTask } from "./domain.mjs";
import { BoardError, toErrorResponse } from "./errors.mjs";
import { BOARD_SCHEMA_VERSION } from "./schema.mjs";

const MIME_TYPES = Object.freeze({
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
});

/**
 * Read and parse a JSON request body with a fixed size limit.
 * @param {import('node:http').IncomingMessage} request HTTP request.
 * @returns {Promise<unknown>}
 */
async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32_768) {
      throw new BoardError("REQUEST_TOO_LARGE", 413, "The request body must be 32 KB or smaller.");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) throw new BoardError("JSON_BODY_REQUIRED", 400, "A JSON request body is required.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BoardError("JSON_BODY_INVALID", 400, "The request body is not valid JSON.");
  }
}

/**
 * Send a JSON response.
 * @param {import('node:http').ServerResponse} response HTTP response.
 * @param {number} status HTTP status.
 * @param {unknown} value Response value.
 */
function sendJson(response, status, value) {
  const body = `${JSON.stringify(value)}\n`;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

/**
 * Start one server-sent event stream and send the server identity immediately.
 * @param {import('node:http').IncomingMessage} request HTTP request that owns the stream.
 * @param {import('node:http').ServerResponse} response Streaming HTTP response.
 * @param {string} serverId Identity for the currently running application process.
 * @param {Set<import('node:http').ServerResponse>} subscribers Active browser streams.
 */
function openEventStream(request, response, serverId, subscribers) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
  });
  response.write(`event: ready\ndata: ${JSON.stringify({ serverId })}\n\n`);
  subscribers.add(response);

  const close = () => subscribers.delete(response);
  request.once("close", close);
  response.once("close", close);
}

/**
 * Notify every connected browser that a committed board document is ready.
 * @param {Set<import('node:http').ServerResponse>} subscribers Active browser streams.
 * @param {string} serverId Identity for the currently running application process.
 * @param {string} changedAt ISO time associated with the successful write.
 */
function broadcastBoardUpdate(subscribers, serverId, changedAt) {
  const message = `event: board-updated\ndata: ${JSON.stringify({ serverId, changedAt })}\n\n`;
  for (const subscriber of subscribers) {
    if (subscriber.destroyed || subscriber.writableEnded) {
      subscribers.delete(subscriber);
      continue;
    }
    subscriber.write(message);
  }
}

/**
 * Extract and decode a task id from an API route.
 * @param {string} pathname Request pathname.
 * @param {RegExp} pattern Route pattern with one id capture.
 * @returns {string | null}
 */
function routeId(pathname, pattern) {
  const match = pathname.match(pattern);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Serve one static browser asset while preventing path traversal.
 * @param {string} assetDirectory Absolute browser asset directory.
 * @param {string} pathname Request pathname.
 * @param {import('node:http').ServerResponse} response HTTP response.
 */
async function serveAsset(assetDirectory, pathname, response) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  const clean = normalize(requested).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(assetDirectory, clean));
  if (!filePath.startsWith(`${resolve(assetDirectory)}/`) && filePath !== resolve(assetDirectory, "index.html")) {
    throw new BoardError("ASSET_PATH_INVALID", 400, "The asset path is invalid.");
  }
  let metadata;
  try {
    metadata = await stat(filePath);
  } catch {
    throw new BoardError("NOT_FOUND", 404, "The requested page was not found.");
  }
  if (!metadata.isFile()) throw new BoardError("NOT_FOUND", 404, "The requested page was not found.");
  const contentType = MIME_TYPES[extname(filePath)];
  if (!contentType) throw new BoardError("ASSET_TYPE_UNSUPPORTED", 415, `The asset type ${extname(filePath)} is not supported.`);
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": metadata.size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  });
  createReadStream(filePath).pipe(response);
}

/**
 * Create the HTTP server without starting a listener.
 * @param {{store: import('./store.mjs').BoardStore, assetDirectory: string, clock?: () => string, serverId?: string}} options Server dependencies.
 * @returns {import('node:http').Server}
 */
export function createBoardServer({ store, assetDirectory, clock = () => new Date().toISOString(), serverId = randomUUID() }) {
  if (!store) throw new BoardError("CONFIG_ERROR", 500, "A board store is required.");
  if (typeof assetDirectory !== "string" || assetDirectory.trim().length === 0) {
    throw new BoardError("CONFIG_ERROR", 500, "BOARD_ASSET_DIR must be a non-empty path.");
  }
  if (typeof serverId !== "string" || serverId.trim().length === 0) {
    throw new BoardError("CONFIG_ERROR", 500, "The server identity must be a non-empty string.");
  }

  const eventSubscribers = new Set();

  /**
   * Commit one validated board change, then notify connected browsers.
   * @param {(board: Record<string, unknown>, changedAt: string) => Record<string, unknown>} mutate Board mutation.
   * @returns {Promise<Record<string, unknown>>} Committed board document.
   */
  async function commitBoardUpdate(mutate) {
    const changedAt = clock();
    const board = await store.update((current) => mutate(current, changedAt));
    broadcastBoardUpdate(eventSubscribers, serverId, changedAt);
    return board;
  }

  const server = createNodeServer(async (request, response) => {
    try {
      if (!request.url || !request.method) throw new BoardError("REQUEST_INVALID", 400, "The HTTP request is incomplete.");
      const url = new URL(request.url, "http://board.local");
      const { pathname } = url;

      if (request.method === "GET" && pathname === "/health") {
        await store.read();
        sendJson(response, 200, { status: "ok", schemaVersion: BOARD_SCHEMA_VERSION });
        return;
      }
      if (request.method === "GET" && pathname === "/api/board") {
        sendJson(response, 200, { board: await store.read() });
        return;
      }
      if (request.method === "GET" && pathname === "/api/events") {
        openEventStream(request, response, serverId, eventSubscribers);
        return;
      }
      if (request.method === "GET" && pathname === "/api/daily-update") {
        const date = url.searchParams.get("date");
        if (!date) throw new BoardError("VALIDATION_ERROR", 400, "The date query parameter is required.", { field: "date" });
        sendJson(response, 200, { update: buildDailyUpdate(await store.read(), date) });
        return;
      }
      if (request.method === "POST" && pathname === "/api/projects") {
        const payload = await readJson(request);
        let project;
        await commitBoardUpdate((board, changedAt) => {
          project = createProject(board, payload, changedAt);
          return board;
        });
        sendJson(response, 201, { project });
        return;
      }
      if (request.method === "POST" && pathname === "/api/tasks") {
        const payload = await readJson(request);
        let task;
        await commitBoardUpdate((board, changedAt) => {
          task = createTask(board, payload, changedAt);
          return board;
        });
        sendJson(response, 201, { task });
        return;
      }
      if (request.method === "POST" && pathname === "/api/supervisor-notes") {
        const payload = await readJson(request);
        let note;
        await commitBoardUpdate((board, changedAt) => {
          note = addSupervisorNote(board, payload, changedAt);
          return board;
        });
        sendJson(response, 201, { note });
        return;
      }
      if (request.method === "POST" && pathname === "/api/supervisor-game-scores") {
        const payload = await readJson(request);
        let score;
        const board = await commitBoardUpdate((current, changedAt) => {
          score = addSupervisorGameScore(current, payload, changedAt);
          return current;
        });
        sendJson(response, 201, { score, leaderboard: board.supervisorGameScores.slice(0, 5) });
        return;
      }

      const taskId = routeId(pathname, /^\/api\/tasks\/([^/]+)$/);
      if (request.method === "PATCH" && taskId) {
        const payload = await readJson(request);
        let task;
        await commitBoardUpdate((board, changedAt) => {
          task = patchTask(board, taskId, payload, changedAt);
          return board;
        });
        sendJson(response, 200, { task });
        return;
      }

      const progressTaskId = routeId(pathname, /^\/api\/tasks\/([^/]+)\/updates$/);
      if (request.method === "POST" && progressTaskId) {
        const payload = await readJson(request);
        let task;
        await commitBoardUpdate((board, changedAt) => {
          task = addProgress(board, progressTaskId, payload, changedAt);
          return board;
        });
        sendJson(response, 201, { task });
        return;
      }

      const proofTaskId = routeId(pathname, /^\/api\/tasks\/([^/]+)\/proof$/);
      if (request.method === "POST" && proofTaskId) {
        const payload = await readJson(request);
        let task;
        await commitBoardUpdate((board, changedAt) => {
          task = addProof(board, proofTaskId, payload, changedAt);
          return board;
        });
        sendJson(response, 201, { task });
        return;
      }

      if (pathname.startsWith("/api/")) {
        throw new BoardError("NOT_FOUND", 404, "The requested API route was not found.");
      }
      if (request.method !== "GET") throw new BoardError("METHOD_NOT_ALLOWED", 405, "This page accepts GET requests only.");
      await serveAsset(assetDirectory, pathname, response);
    } catch (error) {
      const failure = toErrorResponse(error);
      sendJson(response, failure.status, failure.body);
    }
  });

  const heartbeat = setInterval(() => {
    for (const subscriber of eventSubscribers) {
      if (subscriber.destroyed || subscriber.writableEnded) {
        eventSubscribers.delete(subscriber);
        continue;
      }
      subscriber.write(": keep-alive\n\n");
    }
  }, 20_000);
  heartbeat.unref();
  server.once("close", () => {
    clearInterval(heartbeat);
    for (const subscriber of eventSubscribers) subscriber.end();
    eventSubscribers.clear();
  });
  return server;
}

/**
 * Resolve the default public directory for tests and development helpers.
 * @returns {string}
 */
export function defaultPublicDirectory() {
  return resolve(fileURLToPath(new URL("../public", import.meta.url)));
}
