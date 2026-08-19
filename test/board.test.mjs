/**
 * Verifies board persistence, domain rules, HTTP behavior, and the real agent command.
 * Tests use temporary board files and never change the checked-in board.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { addProgress, addProof, addSupervisorGameScore, addSupervisorNote, buildDailyUpdate, createProject, createTask, patchTask } from "../src/domain.mjs";
import { BoardError } from "../src/errors.mjs";
import { createBoardServer, defaultPublicDirectory } from "../src/server.mjs";
import { BoardStore } from "../src/store.mjs";
import {
  SUPERVISOR_GAME,
  advanceSupervisorGame,
  createSupervisorGameState,
  jumpSupervisorGame,
  releaseSupervisorGameJump,
  supervisorGameCollision,
  supervisorGameLevel,
  supervisorObstacleGap,
  supervisorObstacleType,
} from "../public/supervisor-game.js";
import {
  activeProjectIds,
  calendarWeekMetrics,
  calendarWeekStartKey,
  completedToday,
  dateKeyInTimeZone,
  filterCompletedTasks,
  groupCompletedTasks,
} from "../public/view-model.js";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
// Tests seed from the checked-in sample board so a fresh clone passes without a
// local data/board.json (which is gitignored and holds each user's own data).
const seedPath = resolve(projectRoot, "data/board.sample.json");
const cliPath = resolve(projectRoot, "scripts/board.mjs");
const fixedNow = "2026-08-11T17:00:00.000Z";

/** Build a complete task shape for pure browser view tests. */
function viewTask(overrides) {
  return {
    id: "task_view",
    projectId: "project_a",
    title: "Completed release check",
    outcome: "The release is verified.",
    nextAction: "Keep the record.",
    status: "done",
    completedAt: "2026-08-12T19:00:00.000Z",
    updatedAt: "2026-08-12T19:00:00.000Z",
    updates: [{ text: "Verified the release evidence." }],
    proof: [{ label: "Release report", url: "https://example.com/release" }],
    ...overrides,
  };
}

/** Prove Monday boundaries follow the board time zone instead of a rolling window. */
test("calendar week totals start Monday in the board time zone", function calendarWeekViewRules() {
  const timeZone = "America/New_York";
  const now = "2026-08-12T20:00:00.000Z";
  assert.equal(dateKeyInTimeZone(now, timeZone), "2026-08-12");
  assert.equal(calendarWeekStartKey(now, timeZone), "2026-08-10");

  const tasks = [
    viewTask({ id: "monday", completedAt: "2026-08-10T04:01:00.000Z" }),
    viewTask({ id: "sunday", completedAt: "2026-08-10T03:59:00.000Z" }),
    viewTask({ id: "future", completedAt: "2026-08-12T21:00:00.000Z" }),
  ];
  const activity = [
    { type: "progress", createdAt: "2026-08-11T14:00:00.000Z" },
    { type: "proof", createdAt: "2026-08-10T03:59:00.000Z" },
    { type: "status", createdAt: "2026-08-12T15:00:00.000Z" },
  ];
  assert.deepEqual(calendarWeekMetrics(tasks, activity, now, timeZone), { done: 1, progress: 1 });
});

/** Prove today's completion rail is newest-first and excludes other dates and future records. */
test("recent completions contain only today's finished work", function recentCompletionRules() {
  const timeZone = "America/New_York";
  const now = "2026-08-12T20:00:00.000Z";
  const tasks = [
    viewTask({ id: "newer", completedAt: "2026-08-12T19:30:00.000Z" }),
    viewTask({ id: "older", completedAt: "2026-08-12T13:30:00.000Z" }),
    viewTask({ id: "yesterday", completedAt: "2026-08-12T03:59:00.000Z" }),
    viewTask({ id: "future", completedAt: "2026-08-12T20:30:00.000Z" }),
  ];
  assert.deepEqual(completedToday(tasks, now, timeZone).map((task) => task.id), ["newer", "older"]);
});

/** Prove active projects stay short while the archive keeps searchable completed history. */
test("project visibility and completed archive scale independently", function archiveViewRules() {
  const projects = [
    { id: "project_a", title: "Website Redesign" },
    { id: "project_b", title: "API v2" },
  ];
  const tasks = [
    viewTask({ id: "august", projectId: "project_a", completedAt: "2026-08-12T19:00:00.000Z" }),
    viewTask({ id: "july", projectId: "project_b", title: "Board cleanup", outcome: "History stays readable.", completedAt: "2026-07-31T19:00:00.000Z" }),
    viewTask({ id: "active", projectId: "project_b", title: "Active board work", status: "today", completedAt: null }),
  ];
  assert.deepEqual([...activeProjectIds(tasks)], ["project_b"]);
  const matches = filterCompletedTasks(tasks, projects, "release", "project_a");
  assert.deepEqual(matches.map((task) => task.id), ["august"]);
  const groups = groupCompletedTasks(filterCompletedTasks(tasks, projects, "", "all"), "America/New_York");
  assert.deepEqual(groups.map((group) => group.monthKey), ["2026-08", "2026-07"]);
  assert.equal(groups[0].days[0].dateKey, "2026-08-12");
});

/** Prove the game starts, jumps, scores, and stops on a blocker. */
test("supervisor game uses one-button runner mechanics", function supervisorGameMechanics() {
  const game = createSupervisorGameState();
  assert.equal(game.phase, "idle");
  assert.equal(jumpSupervisorGame(game), true);
  assert.equal(game.phase, "running");
  assert.ok(game.playerVelocity < 0);
  advanceSupervisorGame(game, 0, () => 0.5);
  assert.ok(game.playerVelocity < 0);
  assert.equal(game.jumpHeld, true);
  advanceSupervisorGame(game, 0.04, () => 0.5);
  assert.ok(game.playerY < SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize);

  game.playerY = SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize;
  game.playerVelocity = 0;
  game.obstacleX = SUPERVISOR_GAME.playerX;
  advanceSupervisorGame(game, 0, () => 0.5);
  assert.equal(game.phase, "over");
});

/**
 * Simulate one jump without allowing the distant blocker to interfere.
 * @param {number | null} releaseAt Seconds before early release, or null to hold.
 * @returns {{apex: number, landedAt: number, state: Record<string, unknown>}} Jump measurements.
 */
function simulateSupervisorJump(releaseAt) {
  const game = createSupervisorGameState();
  game.phase = "running";
  game.obstacleX = 1_000_000;
  jumpSupervisorGame(game);
  let elapsed = 0;
  let apex = game.playerY;
  let leftFloor = false;
  while (elapsed < 2) {
    if (releaseAt !== null && elapsed >= releaseAt && game.jumpHeld) releaseSupervisorGameJump(game);
    advanceSupervisorGame(game, 0.005, () => 0.5);
    elapsed += 0.005;
    apex = Math.min(apex, game.playerY);
    if (game.playerY < SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize) leftFloor = true;
    if (leftFloor && game.playerY === SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize) {
      return { apex, landedAt: elapsed, state: game };
    }
  }
  throw new Error("The simulated supervisor jump did not land.");
}

/** Prove press duration creates meaningfully different jumps without auto-jumping. */
test("supervisor game supports short and held jumps", function supervisorVariableJumps() {
  const instantRelease = simulateSupervisorJump(0);
  const shortJump = simulateSupervisorJump(0.08);
  const heldJump = simulateSupervisorJump(null);
  assert.ok(Math.abs(instantRelease.apex - shortJump.apex) <= 3);
  assert.ok(shortJump.apex - heldJump.apex >= 20);
  assert.ok(heldJump.landedAt - shortJump.landedAt >= 0.15);
  assert.equal(shortJump.state.jumpHeld, false);
  assert.equal(heldJump.state.jumpHeld, false);

  const released = createSupervisorGameState();
  released.phase = "running";
  jumpSupervisorGame(released);
  advanceSupervisorGame(released, 0.04, () => 0.5);
  const upwardVelocity = released.playerVelocity;
  assert.equal(releaseSupervisorGameJump(released), true);
  assert.equal(released.jumpHeld, false);
  assert.equal(released.jumpReleaseRequested, true);
  assert.equal(released.playerVelocity, upwardVelocity);
  advanceSupervisorGame(released, 0.04, () => 0.5);
  assert.equal(released.jumpReleaseRequested, false);
  assert.ok(released.playerVelocity > upwardVelocity);
  assert.equal(releaseSupervisorGameJump(released), false);
});

/** Prove each blocker has one clear and distinct answer. */
test("supervisor blocker types require short, held, or stay-low play", function supervisorBlockerAnswers() {
  const shortJump = simulateSupervisorJump(0.08);
  const heldJump = simulateSupervisorJump(null);
  const game = createSupervisorGameState();
  game.obstacleX = SUPERVISOR_GAME.playerX;

  game.playerY = shortJump.apex;
  game.obstacleType = "normal";
  game.obstacleWidth = 18;
  game.obstacleHeight = 26;
  game.obstacleY = SUPERVISOR_GAME.floorY - game.obstacleHeight;
  assert.equal(supervisorGameCollision(game), false);

  game.obstacleType = "tall";
  game.obstacleWidth = 20;
  game.obstacleHeight = 44;
  game.obstacleY = SUPERVISOR_GAME.floorY - game.obstacleHeight;
  assert.equal(supervisorGameCollision(game), true);
  game.playerY = heldJump.apex;
  assert.equal(supervisorGameCollision(game), false);

  game.obstacleType = "overhead";
  game.obstacleWidth = 30;
  game.obstacleHeight = 34;
  game.obstacleY = 61;
  game.playerY = SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize;
  assert.equal(supervisorGameCollision(game), false);
  game.playerY = shortJump.apex;
  assert.equal(supervisorGameCollision(game), true);
  game.playerY = heldJump.apex;
  assert.equal(supervisorGameCollision(game), true);
});

/** Prove levels, speed, gaps, and seeded blocker selection follow the fixed curve. */
test("supervisor game follows the twelve-level difficulty curve", function supervisorGameDifficulty() {
  assert.equal(supervisorGameLevel(0), 1);
  assert.equal(supervisorGameLevel(99), 1);
  assert.equal(supervisorGameLevel(100), 2);
  assert.equal(supervisorGameLevel(1_100), 12);
  assert.equal(supervisorGameLevel(10_000), 12);
  assert.equal(supervisorObstacleGap(1, 0), 70);
  assert.equal(supervisorObstacleGap(1, 1), 120);
  assert.equal(supervisorObstacleGap(12, 0), 15);
  assert.equal(supervisorObstacleGap(12, 1), 65);
  assert.equal(supervisorObstacleType(2, 1), "normal");
  assert.equal(supervisorObstacleType(3, 0.59), "normal");
  assert.equal(supervisorObstacleType(3, 0.6), "tall");
  assert.equal(supervisorObstacleType(6, 0.44), "normal");
  assert.equal(supervisorObstacleType(6, 0.45), "tall");
  assert.equal(supervisorObstacleType(6, 0.75), "overhead");
  assert.equal(supervisorObstacleType(9, 0.33), "normal");
  assert.equal(supervisorObstacleType(9, 0.34), "tall");
  assert.equal(supervisorObstacleType(9, 0.67), "overhead");

  const game = createSupervisorGameState();
  game.phase = "running";
  game.distance = 100 * 12;
  game.obstacleX = -game.obstacleWidth - 1;
  const levelTwoRolls = [0.5, 0.5];
  advanceSupervisorGame(game, 0, () => levelTwoRolls.shift());
  assert.equal(game.level, 2);
  assert.equal(game.speed, 180);
  assert.equal(game.obstacleType, "normal");
  assert.equal(game.obstacleX, 410);

  game.distance = 1_100 * 12;
  game.obstacleX = -game.obstacleWidth - 1;
  const levelTwelveRolls = [0.99, 0];
  advanceSupervisorGame(game, 0, () => levelTwelveRolls.shift());
  assert.equal(game.level, 12);
  assert.equal(game.speed, 380);
  assert.equal(game.obstacleType, "overhead");
  assert.equal(game.obstacleX, 335);
});

/** Prove the hardest tall-to-overhead sequence leaves a real recovery window. */
test("supervisor game keeps the hardest generated transition fair", function supervisorGameFairness() {
  const game = createSupervisorGameState();
  game.phase = "running";
  game.distance = 1_100 * 12;
  game.score = 1_100;
  game.level = 12;
  game.speed = 380;
  game.obstacleType = "tall";
  game.obstacleWidth = 20;
  game.obstacleHeight = 44;
  game.obstacleY = SUPERVISOR_GAME.floorY - game.obstacleHeight;
  game.obstacleX = SUPERVISOR_GAME.playerX + 75;
  jumpSupervisorGame(game);

  const rolls = [0.99, 0];
  let elapsed = 0;
  let leftFloor = false;
  let landingAt = null;
  let overheadArrivalAt = null;
  while (elapsed < 2 && overheadArrivalAt === null) {
    advanceSupervisorGame(game, 0.005, () => rolls.shift());
    elapsed += 0.005;
    assert.notEqual(game.phase, "over");
    if (game.playerY < SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize) leftFloor = true;
    if (leftFloor && landingAt === null && game.playerY === SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize) landingAt = elapsed;
    if (game.obstacleType === "overhead" && game.obstacleX <= SUPERVISOR_GAME.playerX + SUPERVISOR_GAME.playerSize - 3) {
      overheadArrivalAt = elapsed;
    }
  }
  assert.notEqual(landingAt, null);
  assert.notEqual(overheadArrivalAt, null);
  assert.ok(overheadArrivalAt - landingAt >= 0.12);
  assert.equal(game.phase, "running");
});

/**
 * Create an isolated copy of the checked-in board.
 * @returns {Promise<{directory: string, boardPath: string, store: BoardStore}>}
 */
async function temporaryBoard() {
  const directory = await mkdtemp(resolve(tmpdir(), "fieldboard-"));
  const boardPath = resolve(directory, "board.json");
  await copyFile(seedPath, boardPath);
  return { directory, boardPath, store: new BoardStore(boardPath) };
}

/**
 * Start a board server on an unused loopback port.
 * @param {BoardStore} store Isolated store.
 * @returns {Promise<{server: import('node:http').Server, url: string}>}
 */
async function startTestServer(store) {
  const server = createBoardServer({
    store,
    assetDirectory: defaultPublicDirectory(),
    clock: () => fixedNow,
    serverId: "test-server",
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not return a TCP address.");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

/**
 * Read one named event from a server-sent event response.
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader Stream reader.
 * @param {string} expectedEvent Event name to wait for.
 * @returns {Promise<Record<string, unknown>>} Parsed JSON event data.
 */
async function readSseEvent(reader, expectedEvent) {
  const decoder = new TextDecoder();
  let buffer = "";
  const expiresAt = Date.now() + 2_000;

  while (Date.now() < expiresAt) {
    const remaining = Math.max(expiresAt - Date.now(), 1);
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${expectedEvent}.`)), remaining)),
    ]);
    if (result.done) throw new Error(`The event stream closed before ${expectedEvent}.`);
    buffer += decoder.decode(result.value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      if (eventLine === `event: ${expectedEvent}` && dataLine) return JSON.parse(dataLine.slice(6));
    }
  }
  throw new Error(`Timed out waiting for ${expectedEvent}.`);
}

/**
 * Stop a test server.
 * @param {import('node:http').Server} server Running server.
 */
async function stopTestServer(server) {
  await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
}

/**
 * Execute the real CLI and collect its exit state.
 * @param {string} url Test board URL.
 * @param {string[]} args CLI arguments.
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
async function runCli(url, args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: { ...process.env, BOARD_URL: url },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", rejectRun);
    child.once("close", (code) => resolveRun({
      code: code ?? -1,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
  });
}

/** Prove a failed atomic write preserves the committed board bytes. */
test("failed write leaves the prior board file byte-for-byte unchanged", async function failedWritePreservesBoard() {
  const { boardPath } = await temporaryBoard();
  const original = await readFile(boardPath);
  const failingStore = new BoardStore(boardPath, {
    beforeRename: async () => {
      throw new Error("simulated rename boundary failure");
    },
  });

  await assert.rejects(
    failingStore.update((board) => {
      createTask(board, {
        projectId: "project_website_redesign",
        title: "This write must fail",
        outcome: "The original file stays unchanged.",
        nextAction: "Inspect the preserved bytes.",
        status: "today",
        priority: "P2",
        dueDate: null,
      }, fixedNow);
      return board;
    }),
    (error) => error instanceof BoardError && error.code === "BOARD_WRITE_FAILED",
  );
  assert.deepEqual(await readFile(boardPath), original);
});

/** Prove malformed persisted data stops the store instead of being replaced. */
test("invalid stored data stops startup with a specific error", async function invalidDataStopsRead() {
  const { boardPath, store } = await temporaryBoard();
  await writeFile(boardPath, "{not-json\n", "utf8");
  await assert.rejects(store.read(), (error) => error instanceof BoardError && error.code === "BOARD_JSON_INVALID");
});

/** Prove supported legacy schemas upgrade without rewriting on read. */
test("legacy schemas migrate to notes and an empty game leaderboard", async function legacyBoardMigrates() {
  const { boardPath, store } = await temporaryBoard();
  const legacy = JSON.parse(await readFile(boardPath, "utf8"));
  legacy.schemaVersion = 1;
  delete legacy.supervisorNotes;
  delete legacy.supervisorGameScores;
  await writeFile(boardPath, `${JSON.stringify(legacy, null, 2)}\n`, "utf8");
  const before = await readFile(boardPath);

  const board = await store.read();
  assert.equal(board.schemaVersion, 3);
  assert.deepEqual(board.supervisorNotes, []);
  assert.deepEqual(board.supervisorGameScores, []);
  assert.deepEqual(await readFile(boardPath), before);
});

/** Prove the immediately prior schema adds only the new bounded score list. */
test("schema version 2 migrates to an empty game leaderboard", async function versionTwoMigrates() {
  const { boardPath, store } = await temporaryBoard();
  const legacy = JSON.parse(await readFile(boardPath, "utf8"));
  legacy.schemaVersion = 2;
  delete legacy.supervisorGameScores;
  await writeFile(boardPath, `${JSON.stringify(legacy, null, 2)}\n`, "utf8");

  const board = await store.read();
  assert.equal(board.schemaVersion, 3);
  assert.deepEqual(board.supervisorGameScores, []);
});

/** Prove migration never discards a notes field from an invalid legacy document. */
test("legacy migration rejects an unexpected notes field instead of replacing it", async function legacyNotesAreNotDiscarded() {
  const { boardPath, store } = await temporaryBoard();
  const invalidLegacy = JSON.parse(await readFile(boardPath, "utf8"));
  invalidLegacy.schemaVersion = 1;
  invalidLegacy.supervisorNotes = [{ unexpected: "must not disappear" }];
  await writeFile(boardPath, `${JSON.stringify(invalidLegacy, null, 2)}\n`, "utf8");
  await assert.rejects(store.read(), (error) => error instanceof BoardError && error.code === "UNSUPPORTED_SCHEMA");
});

/** Prove note fields, identity status, ordering, and task references. */
test("supervisor notes are unverified and may reference a real task", async function supervisorNoteRules() {
  const { store } = await temporaryBoard();
  await store.update((board) => {
    addSupervisorNote(board, {
      author: "Doug Ruby",
      comment: "Strong visibility. Add the release proof when ready.",
      taskId: "task_hero_redesign",
    }, fixedNow);
    return board;
  });

  const board = await store.read();
  assert.equal(board.supervisorNotes[0].author, "Doug Ruby");
  assert.equal(board.supervisorNotes[0].taskId, "task_hero_redesign");
  assert.equal(board.supervisorNotes[0].identityStatus, "unverified");
  assert.equal(board.supervisorNotes[0].createdAt, fixedNow);

  await assert.rejects(
    store.update((nextBoard) => {
      addSupervisorNote(nextBoard, { author: "Chad", comment: "Missing task.", taskId: "task_missing" }, fixedNow);
      return nextBoard;
    }),
    (error) => error instanceof BoardError && error.code === "TASK_NOT_FOUND",
  );
});

/** Prove game results are unverified, sorted, and capped without touching work data. */
test("supervisor game scores form a bounded shared leaderboard", async function supervisorGameScoreRules() {
  const { store } = await temporaryBoard();
  await store.update((board) => {
    const taskCount = board.tasks.length;
    for (let index = 0; index < 30; index += 1) {
      const minute = String(index).padStart(2, "0");
      addSupervisorGameScore(board, { name: `Supervisor ${index}`, score: index }, `2026-08-11T17:${minute}:00.000Z`);
    }
    assert.equal(board.tasks.length, taskCount);
    return board;
  });

  const board = await store.read();
  assert.equal(board.supervisorGameScores.length, 25);
  assert.equal(board.supervisorGameScores[0].name, "Supervisor 29");
  assert.equal(board.supervisorGameScores.at(-1).name, "Supervisor 5");
  assert.equal(board.supervisorGameScores[0].identityStatus, "unverified");

  await assert.rejects(
    store.update((nextBoard) => {
      addSupervisorGameScore(nextBoard, { name: "Nope", score: 1.5 }, fixedNow);
      return nextBoard;
    }),
    (error) => error instanceof BoardError && error.code === "VALIDATION_ERROR",
  );
});

/** Prove the domain records progress, proof, blockers, completion, and daily text. */
test("domain transitions keep blocker and completion invariants", async function domainTransitions() {
  const { store } = await temporaryBoard();
  let taskId;
  await store.update((board) => {
    const task = createTask(board, {
      projectId: "project_website_redesign",
      title: "Exercise task lifecycle",
      outcome: "Every work state has clear evidence.",
      nextAction: "Record progress.",
      status: "today",
      priority: "P1",
      dueDate: null,
    }, fixedNow);
    taskId = task.id;
    addProgress(board, task.id, { text: "Finished the first check.", nextAction: "Ask for access." }, fixedNow);
    addProof(board, task.id, { label: "Test output", url: "https://example.com/test" }, fixedNow);
    patchTask(board, task.id, {
      status: "blocked",
      nextAction: "Resume after access is granted.",
      blocker: { reason: "The account is locked.", ask: "Chad, please restore access." },
    }, fixedNow);
    return board;
  });

  let board = await store.read();
  let task = board.tasks.find((candidate) => candidate.id === taskId);
  assert.equal(task.status, "blocked");
  assert.equal(task.proof.length, 1);
  assert.match(buildDailyUpdate(board, "2026-08-11").text, /Chad, please restore access/);

  await store.update((nextBoard) => {
    patchTask(nextBoard, taskId, { status: "done" }, fixedNow);
    return nextBoard;
  });
  board = await store.read();
  task = board.tasks.find((candidate) => candidate.id === taskId);
  assert.equal(task.status, "done");
  assert.equal(task.blocker, null);
  assert.equal(task.blockedAt, null);
  assert.equal(task.completedAt, fixedNow);
});

/** Prove a task can move to a real project and rejects a missing project. */
test("project creation and task reassignment preserve project integrity", async function projectReassignment() {
  const { store } = await temporaryBoard();
  let projectId;
  await store.update((board) => {
    const project = createProject(board, {
      title: "Credentialing",
      outcome: "Keep credential storage work separate and visible.",
      color: "rose",
    }, fixedNow);
    projectId = project.id;
    patchTask(board, "task_hero_redesign", { projectId }, fixedNow);
    return board;
  });

  const board = await store.read();
  const task = board.tasks.find((candidate) => candidate.id === "task_hero_redesign");
  assert.equal(task.projectId, projectId);
  assert.match(board.activity[0].message, /Moved from Website Redesign to Credentialing/);

  await assert.rejects(
    store.update((nextBoard) => {
      patchTask(nextBoard, "task_hero_redesign", { projectId: "project_missing" }, fixedNow);
      return nextBoard;
    }),
    (error) => error instanceof BoardError && error.code === "PROJECT_NOT_FOUND",
  );
});

/** Prove API writes validate input and preserve the board after rejection. */
test("HTTP API rejects invalid input without changing the board", async function apiRejectsInvalidInput() {
  const { boardPath, store } = await temporaryBoard();
  const { server, url } = await startTestServer(store);
  try {
    const health = await fetch(`${url}/health`);
    assert.equal(health.status, 200);
    const before = await readFile(boardPath);
    const response = await fetch(`${url}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Missing required fields" }),
    });
    const payload = await response.json();
    assert.equal(response.status, 400);
    assert.equal(payload.error.code, "VALIDATION_ERROR");
    assert.deepEqual(await readFile(boardPath), before);
  } finally {
    await stopTestServer(server);
  }
});

/** Prove live streams identify the app and signal only committed board writes. */
test("SSE stream reports successful board updates without signaling rejected writes", async function liveUpdateStream() {
  const { store } = await temporaryBoard();
  const { server, url } = await startTestServer(store);
  const controller = new AbortController();
  let reader;
  try {
    const response = await fetch(`${url}/api/events`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    assert.match(response.headers.get("cache-control"), /no-transform/);
    assert.ok(response.body);
    reader = response.body.getReader();

    const ready = await readSseEvent(reader, "ready");
    assert.equal(ready.serverId, "test-server");

    const created = await fetch(`${url}/api/supervisor-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "Live test", comment: "This should signal.", taskId: null }),
    });
    assert.equal(created.status, 201);
    const update = await readSseEvent(reader, "board-updated");
    assert.equal(update.serverId, "test-server");
    assert.equal(update.changedAt, fixedNow);

    const rejected = await fetch(`${url}/api/supervisor-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "Live test", comment: "This must not signal.", taskId: "task_missing" }),
    });
    assert.equal(rejected.status, 404);
    const unexpectedEvent = reader.read().then(() => "event", () => "closed");
    const outcome = await Promise.race([
      unexpectedEvent,
      new Promise((resolveWait) => setTimeout(() => resolveWait("quiet"), 120)),
    ]);
    assert.equal(outcome, "quiet");
  } finally {
    controller.abort();
    if (reader) await reader.cancel().catch(() => undefined);
    await stopTestServer(server);
  }
});

/** Prove the public note API accepts valid feedback and rejects bad references atomically. */
test("HTTP API creates a supervisor note and rejects an unknown task", async function supervisorNoteApi() {
  const { boardPath, store } = await temporaryBoard();
  const { server, url } = await startTestServer(store);
  try {
    const created = await fetch(`${url}/api/supervisor-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "Jordan Lee", comment: "Keep this current.", taskId: null }),
    });
    const createdPayload = await created.json();
    assert.equal(created.status, 201);
    assert.equal(createdPayload.note.identityStatus, "unverified");
    assert.equal(createdPayload.note.taskId, null);

    const beforeRejectedWrite = await readFile(boardPath);
    const rejected = await fetch(`${url}/api/supervisor-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: "Jordan Lee", comment: "Bad task link.", taskId: "task_missing" }),
    });
    const rejectedPayload = await rejected.json();
    assert.equal(rejected.status, 404);
    assert.equal(rejectedPayload.error.code, "TASK_NOT_FOUND");
    assert.deepEqual(await readFile(boardPath), beforeRejectedWrite);
  } finally {
    await stopTestServer(server);
  }
});

/** Prove the public game API validates input and returns a shared top-five list. */
test("HTTP API records a supervisor game score", async function supervisorGameScoreApi() {
  const { boardPath, store } = await temporaryBoard();
  const { server, url } = await startTestServer(store);
  try {
    const created = await fetch(`${url}/api/supervisor-game-scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alex Chen", score: 42 }),
    });
    const payload = await created.json();
    assert.equal(created.status, 201);
    assert.equal(payload.score.name, "Alex Chen");
    assert.equal(payload.score.identityStatus, "unverified");
    assert.deepEqual(payload.leaderboard.map((entry) => entry.score), [42]);

    const beforeRejectedWrite = await readFile(boardPath);
    const rejected = await fetch(`${url}/api/supervisor-game-scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Cheater", score: "infinite" }),
    });
    const rejectedPayload = await rejected.json();
    assert.equal(rejected.status, 400);
    assert.equal(rejectedPayload.error.code, "VALIDATION_ERROR");
    assert.deepEqual(await readFile(boardPath), beforeRejectedWrite);
  } finally {
    await stopTestServer(server);
  }
});

/** Prove the real agent CLI handles the full work lifecycle and strict invalid input. */
test("agent CLI creates, updates, blocks, completes, and fails clearly", async function cliLifecycle() {
  const { store } = await temporaryBoard();
  const { server, url } = await startTestServer(store);
  try {
    const help = await runCli(url, ["--help"]);
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /^Usage:/);

    const projectCreated = await runCli(url, [
      "project-add", "--title", "Credentialing", "--outcome", "Show credential work separately.", "--color", "rose",
    ]);
    assert.equal(projectCreated.code, 0, projectCreated.stderr);
    const projectId = projectCreated.stdout.split("\t")[0];
    assert.match(projectId, /^project_/);

    const created = await runCli(url, [
      "add", "--project", "project_website_redesign", "--title", "CLI proof task",
      "--outcome", "The real CLI proves every state change.", "--next", "Record progress.",
      "--status", "today", "--priority", "P1",
    ]);
    assert.equal(created.code, 0, created.stderr);
    const taskId = created.stdout.split("\t")[0];
    assert.match(taskId, /^task_/);

    const reprojected = await runCli(url, ["reproject", "--task", taskId, "--project", projectId]);
    assert.equal(reprojected.code, 0, reprojected.stderr);
    const movedBoard = await store.read();
    assert.equal(movedBoard.tasks.find((task) => task.id === taskId).projectId, projectId);

    const progressed = await runCli(url, ["progress", "--task", taskId, "--text", "Recorded through the CLI.", "--next", "Raise a test blocker."]);
    assert.equal(progressed.code, 0, progressed.stderr);

    const blocked = await runCli(url, [
      "block", "--task", taskId, "--reason", "Test dependency is missing.",
      "--ask", "Provide the test dependency.", "--next", "Finish after the dependency arrives.",
    ]);
    assert.equal(blocked.code, 0, blocked.stderr);
    assert.match(blocked.stdout, /\tblocked\t/);

    const done = await runCli(url, ["done", "--task", taskId]);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /\tdone\t/);

    const invalid = await runCli(url, ["add", "--title", "Missing most fields"]);
    assert.notEqual(invalid.code, 0);
    assert.match(invalid.stderr, /^CLI_INPUT_INVALID:/);
  } finally {
    await stopTestServer(server);
  }
});
