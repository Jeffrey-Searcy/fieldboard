/**
 * Validates the complete board document and all public write payloads.
 * Validation fails closed so missing fields never turn into silent defaults.
 */

import { BoardError } from "./errors.mjs";

export const TASK_STATUSES = Object.freeze(["today", "next", "blocked", "done"]);
export const TASK_PRIORITIES = Object.freeze(["P0", "P1", "P2", "P3"]);
export const PROJECT_COLORS = Object.freeze(["orange", "blue", "green", "rose"]);
export const BOARD_SCHEMA_VERSION = 3;

/**
 * Upgrade the only supported legacy document without hiding malformed data.
 * Full validation runs immediately after this deterministic shape change.
 * @param {unknown} board Parsed board document.
 * @returns {unknown} Current-shape candidate document.
 */
export function migrateBoardDocument(board) {
  if (board === null || typeof board !== "object" || Array.isArray(board)) return board;
  let candidate = board;
  if (candidate.schemaVersion === 1) {
    if (Object.hasOwn(candidate, "supervisorNotes")) return candidate;
    candidate = { ...candidate, schemaVersion: 2, supervisorNotes: [] };
  }
  if (candidate.schemaVersion === 2) {
    if (Object.hasOwn(candidate, "supervisorGameScores")) return candidate;
    candidate = { ...candidate, schemaVersion: BOARD_SCHEMA_VERSION, supervisorGameScores: [] };
  }
  return candidate;
}

/**
 * Assert that a value is a plain object.
 * @param {unknown} value Candidate value.
 * @param {string} path Field path used in the error.
 * @returns {asserts value is Record<string, unknown>}
 */
function assertObject(value, path) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw validationError(path, "must be an object");
  }
}

/**
 * Assert that a value is a non-empty string within a safe length.
 * @param {unknown} value Candidate value.
 * @param {string} path Field path used in the error.
 * @param {number} maxLength Maximum accepted characters.
 */
function assertText(value, path, maxLength) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(path, "must be a non-empty string");
  }
  if (value.length > maxLength) {
    throw validationError(path, `must be ${maxLength} characters or fewer`);
  }
}

/**
 * Assert that a value is an ISO timestamp.
 * @param {unknown} value Candidate value.
 * @param {string} path Field path used in the error.
 */
function assertTimestamp(value, path) {
  assertText(value, path, 64);
  if (Number.isNaN(Date.parse(value))) {
    throw validationError(path, "must be an ISO timestamp");
  }
}

/**
 * Assert that an object contains only known keys.
 * @param {Record<string, unknown>} value Object to inspect.
 * @param {string[]} allowedKeys Accepted keys.
 * @param {string} path Field path used in the error.
 */
function assertKnownKeys(value, allowedKeys, path) {
  const unknown = Object.keys(value).filter((key) => !allowedKeys.includes(key));
  if (unknown.length > 0) {
    throw validationError(path, `contains unknown field: ${unknown.join(", ")}`);
  }
}

/**
 * Create a consistent validation error.
 * @param {string} field Invalid field path.
 * @param {string} reason Plain failure reason.
 * @returns {BoardError}
 */
function validationError(field, reason) {
  return new BoardError("VALIDATION_ERROR", 400, `${field} ${reason}.`, { field, reason });
}

/**
 * Validate one proof record stored on a task.
 * @param {unknown} proof Candidate proof.
 * @param {string} path Array path.
 */
function validateProof(proof, path) {
  assertObject(proof, path);
  assertKnownKeys(proof, ["id", "label", "url", "addedAt"], path);
  assertText(proof.id, `${path}.id`, 128);
  assertText(proof.label, `${path}.label`, 120);
  assertText(proof.url, `${path}.url`, 2000);
  assertTimestamp(proof.addedAt, `${path}.addedAt`);

  let parsed;
  try {
    parsed = new URL(proof.url);
  } catch {
    throw validationError(`${path}.url`, "must be an absolute HTTP or HTTPS URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw validationError(`${path}.url`, "must use HTTP or HTTPS");
  }
}

/**
 * Validate one progress update stored on a task.
 * @param {unknown} update Candidate update.
 * @param {string} path Array path.
 */
function validateUpdate(update, path) {
  assertObject(update, path);
  assertKnownKeys(update, ["id", "text", "createdAt"], path);
  assertText(update.id, `${path}.id`, 128);
  assertText(update.text, `${path}.text`, 500);
  assertTimestamp(update.createdAt, `${path}.createdAt`);
}

/**
 * Validate one stored task and its state invariants.
 * @param {unknown} task Candidate task.
 * @param {string} path Array path.
 */
function validateTask(task, path) {
  assertObject(task, path);
  assertKnownKeys(task, [
    "id", "projectId", "title", "outcome", "nextAction", "status", "priority",
    "dueDate", "createdAt", "updatedAt", "completedAt", "blockedAt", "blocker",
    "proof", "updates",
  ], path);
  assertText(task.id, `${path}.id`, 128);
  assertText(task.projectId, `${path}.projectId`, 128);
  assertText(task.title, `${path}.title`, 160);
  assertText(task.outcome, `${path}.outcome`, 500);
  assertText(task.nextAction, `${path}.nextAction`, 500);
  if (!TASK_STATUSES.includes(task.status)) {
    throw validationError(`${path}.status`, `must be one of ${TASK_STATUSES.join(", ")}`);
  }
  if (!TASK_PRIORITIES.includes(task.priority)) {
    throw validationError(`${path}.priority`, `must be one of ${TASK_PRIORITIES.join(", ")}`);
  }
  if (task.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate))) {
    throw validationError(`${path}.dueDate`, "must be null or YYYY-MM-DD");
  }
  assertTimestamp(task.createdAt, `${path}.createdAt`);
  assertTimestamp(task.updatedAt, `${path}.updatedAt`);
  if (task.completedAt !== null) assertTimestamp(task.completedAt, `${path}.completedAt`);
  if (task.blockedAt !== null) assertTimestamp(task.blockedAt, `${path}.blockedAt`);

  if (task.status === "blocked") {
    assertTimestamp(task.blockedAt, `${path}.blockedAt`);
    assertObject(task.blocker, `${path}.blocker`);
    assertKnownKeys(task.blocker, ["reason", "ask"], `${path}.blocker`);
    assertText(task.blocker.reason, `${path}.blocker.reason`, 500);
    assertText(task.blocker.ask, `${path}.blocker.ask`, 500);
  } else if (task.blocker !== null || task.blockedAt !== null) {
    throw validationError(path, "must clear blocker and blockedAt outside the blocked state");
  }

  if (task.status === "done" && task.completedAt === null) {
    throw validationError(`${path}.completedAt`, "must be set for a done task");
  }
  if (task.status !== "done" && task.completedAt !== null) {
    throw validationError(`${path}.completedAt`, "must be null outside the done state");
  }
  if (!Array.isArray(task.proof)) throw validationError(`${path}.proof`, "must be an array");
  if (!Array.isArray(task.updates)) throw validationError(`${path}.updates`, "must be an array");
  task.proof.forEach((item, index) => validateProof(item, `${path}.proof[${index}]`));
  task.updates.forEach((item, index) => validateUpdate(item, `${path}.updates[${index}]`));
}

/**
 * Validate a complete persisted board document.
 * @param {unknown} board Candidate document.
 * @returns {asserts board is Record<string, unknown>}
 */
export function validateBoard(board) {
  assertObject(board, "board");
  assertKnownKeys(board, ["schemaVersion", "profile", "projects", "tasks", "activity", "supervisorNotes", "supervisorGameScores"], "board");
  if (board.schemaVersion !== BOARD_SCHEMA_VERSION) {
    throw new BoardError("UNSUPPORTED_SCHEMA", 500, `The board schemaVersion must be ${BOARD_SCHEMA_VERSION}.`, { found: board.schemaVersion });
  }

  assertObject(board.profile, "board.profile");
  assertKnownKeys(board.profile, ["name", "role", "audience", "timeZone"], "board.profile");
  assertText(board.profile.name, "board.profile.name", 120);
  assertText(board.profile.role, "board.profile.role", 120);
  assertText(board.profile.timeZone, "board.profile.timeZone", 120);
  if (!Array.isArray(board.profile.audience) || board.profile.audience.length === 0) {
    throw validationError("board.profile.audience", "must be a non-empty array");
  }
  board.profile.audience.forEach((person, index) => assertText(person, `board.profile.audience[${index}]`, 120));
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: board.profile.timeZone }).format(new Date());
  } catch {
    throw validationError("board.profile.timeZone", "must be a valid IANA time zone");
  }

  if (!Array.isArray(board.projects)) throw validationError("board.projects", "must be an array");
  if (!Array.isArray(board.tasks)) throw validationError("board.tasks", "must be an array");
  if (!Array.isArray(board.activity)) throw validationError("board.activity", "must be an array");
  if (!Array.isArray(board.supervisorNotes)) throw validationError("board.supervisorNotes", "must be an array");
  if (!Array.isArray(board.supervisorGameScores)) throw validationError("board.supervisorGameScores", "must be an array");

  const projectIds = new Set();
  board.projects.forEach((project, index) => {
    const path = `board.projects[${index}]`;
    assertObject(project, path);
    assertKnownKeys(project, ["id", "title", "outcome", "color", "createdAt"], path);
    assertText(project.id, `${path}.id`, 128);
    assertText(project.title, `${path}.title`, 120);
    assertText(project.outcome, `${path}.outcome`, 500);
    if (!PROJECT_COLORS.includes(project.color)) {
      throw validationError(`${path}.color`, `must be one of ${PROJECT_COLORS.join(", ")}`);
    }
    assertTimestamp(project.createdAt, `${path}.createdAt`);
    if (projectIds.has(project.id)) throw validationError(`${path}.id`, "must be unique");
    projectIds.add(project.id);
  });

  const taskIds = new Set();
  board.tasks.forEach((task, index) => {
    const path = `board.tasks[${index}]`;
    validateTask(task, path);
    if (!projectIds.has(task.projectId)) throw validationError(`${path}.projectId`, "must match a project");
    if (taskIds.has(task.id)) throw validationError(`${path}.id`, "must be unique");
    taskIds.add(task.id);
  });

  board.activity.forEach((entry, index) => {
    const path = `board.activity[${index}]`;
    assertObject(entry, path);
    assertKnownKeys(entry, ["id", "taskId", "type", "message", "createdAt"], path);
    assertText(entry.id, `${path}.id`, 128);
    assertText(entry.taskId, `${path}.taskId`, 128);
    assertText(entry.type, `${path}.type`, 64);
    assertText(entry.message, `${path}.message`, 500);
    assertTimestamp(entry.createdAt, `${path}.createdAt`);
    if (!taskIds.has(entry.taskId)) throw validationError(`${path}.taskId`, "must match a task");
  });

  const noteIds = new Set();
  board.supervisorNotes.forEach((note, index) => {
    const path = `board.supervisorNotes[${index}]`;
    assertObject(note, path);
    assertKnownKeys(note, ["id", "author", "comment", "taskId", "identityStatus", "createdAt"], path);
    assertText(note.id, `${path}.id`, 128);
    assertText(note.author, `${path}.author`, 120);
    assertText(note.comment, `${path}.comment`, 1000);
    if (note.taskId !== null) {
      assertText(note.taskId, `${path}.taskId`, 128);
      if (!taskIds.has(note.taskId)) throw validationError(`${path}.taskId`, "must match a task or be null");
    }
    if (note.identityStatus !== "unverified") {
      throw validationError(`${path}.identityStatus`, "must be unverified until an authenticated identity source is added");
    }
    assertTimestamp(note.createdAt, `${path}.createdAt`);
    if (noteIds.has(note.id)) throw validationError(`${path}.id`, "must be unique");
    noteIds.add(note.id);
  });

  const scoreIds = new Set();
  board.supervisorGameScores.forEach((score, index) => {
    const path = `board.supervisorGameScores[${index}]`;
    assertObject(score, path);
    assertKnownKeys(score, ["id", "name", "score", "identityStatus", "createdAt"], path);
    assertText(score.id, `${path}.id`, 128);
    assertText(score.name, `${path}.name`, 40);
    if (!Number.isInteger(score.score) || score.score < 0 || score.score > 999_999) {
      throw validationError(`${path}.score`, "must be an integer from 0 through 999999");
    }
    if (score.identityStatus !== "unverified") {
      throw validationError(`${path}.identityStatus`, "must be unverified until an authenticated identity source is added");
    }
    assertTimestamp(score.createdAt, `${path}.createdAt`);
    if (scoreIds.has(score.id)) throw validationError(`${path}.id`, "must be unique");
    scoreIds.add(score.id);
  });
}

/**
 * Validate a task creation payload.
 * @param {unknown} payload Candidate request body.
 */
export function validateCreateTask(payload) {
  assertObject(payload, "task");
  assertKnownKeys(payload, ["projectId", "title", "outcome", "nextAction", "status", "priority", "dueDate"], "task");
  assertText(payload.projectId, "task.projectId", 128);
  assertText(payload.title, "task.title", 160);
  assertText(payload.outcome, "task.outcome", 500);
  assertText(payload.nextAction, "task.nextAction", 500);
  if (!["today", "next"].includes(payload.status)) {
    throw validationError("task.status", "must be today or next when a task is created");
  }
  if (!TASK_PRIORITIES.includes(payload.priority)) {
    throw validationError("task.priority", `must be one of ${TASK_PRIORITIES.join(", ")}`);
  }
  if (payload.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(payload.dueDate))) {
    throw validationError("task.dueDate", "must be null or YYYY-MM-DD");
  }
}

/**
 * Validate a task patch payload including blocker state requirements.
 * @param {unknown} payload Candidate request body.
 */
export function validateTaskPatch(payload) {
  assertObject(payload, "patch");
  assertKnownKeys(payload, ["projectId", "title", "outcome", "nextAction", "status", "priority", "dueDate", "blocker"], "patch");
  if (Object.keys(payload).length === 0) throw validationError("patch", "must contain at least one field");
  if ("projectId" in payload) assertText(payload.projectId, "patch.projectId", 128);
  if ("title" in payload) assertText(payload.title, "patch.title", 160);
  if ("outcome" in payload) assertText(payload.outcome, "patch.outcome", 500);
  if ("nextAction" in payload) assertText(payload.nextAction, "patch.nextAction", 500);
  if ("status" in payload && !TASK_STATUSES.includes(payload.status)) {
    throw validationError("patch.status", `must be one of ${TASK_STATUSES.join(", ")}`);
  }
  if ("priority" in payload && !TASK_PRIORITIES.includes(payload.priority)) {
    throw validationError("patch.priority", `must be one of ${TASK_PRIORITIES.join(", ")}`);
  }
  if ("dueDate" in payload && payload.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(payload.dueDate))) {
    throw validationError("patch.dueDate", "must be null or YYYY-MM-DD");
  }
  if (payload.status === "blocked") {
    assertObject(payload.blocker, "patch.blocker");
    assertKnownKeys(payload.blocker, ["reason", "ask"], "patch.blocker");
    assertText(payload.blocker.reason, "patch.blocker.reason", 500);
    assertText(payload.blocker.ask, "patch.blocker.ask", 500);
  }
  if ("blocker" in payload && payload.status !== "blocked") {
    throw validationError("patch.blocker", "is accepted only when status is blocked");
  }
}

/**
 * Validate a progress update request.
 * @param {unknown} payload Candidate request body.
 */
export function validateProgress(payload) {
  assertObject(payload, "progress");
  assertKnownKeys(payload, ["text", "nextAction"], "progress");
  assertText(payload.text, "progress.text", 500);
  if ("nextAction" in payload) assertText(payload.nextAction, "progress.nextAction", 500);
}

/**
 * Validate a proof request.
 * @param {unknown} payload Candidate request body.
 */
export function validateProofInput(payload) {
  assertObject(payload, "proof");
  assertKnownKeys(payload, ["label", "url"], "proof");
  const candidate = { id: "validation", addedAt: new Date().toISOString(), ...payload };
  validateProof(candidate, "proof");
}

/**
 * Validate a project creation request.
 * @param {unknown} payload Candidate request body.
 */
export function validateCreateProject(payload) {
  assertObject(payload, "project");
  assertKnownKeys(payload, ["title", "outcome", "color"], "project");
  assertText(payload.title, "project.title", 120);
  assertText(payload.outcome, "project.outcome", 500);
  if (!PROJECT_COLORS.includes(payload.color)) {
    throw validationError("project.color", `must be one of ${PROJECT_COLORS.join(", ")}`);
  }
}

/**
 * Validate a supervisor note request before the server adds trusted fields.
 * @param {unknown} payload Candidate request body.
 */
export function validateCreateSupervisorNote(payload) {
  assertObject(payload, "supervisorNote");
  assertKnownKeys(payload, ["author", "comment", "taskId"], "supervisorNote");
  assertText(payload.author, "supervisorNote.author", 120);
  assertText(payload.comment, "supervisorNote.comment", 1000);
  if (payload.taskId !== null) assertText(payload.taskId, "supervisorNote.taskId", 128);
}

/**
 * Validate an untrusted supervisor game score before the server adds trusted fields.
 * @param {unknown} payload Candidate score request.
 */
export function validateCreateSupervisorGameScore(payload) {
  assertObject(payload, "supervisorGameScore");
  assertKnownKeys(payload, ["name", "score"], "supervisorGameScore");
  assertText(payload.name, "supervisorGameScore.name", 40);
  if (!Number.isInteger(payload.score) || payload.score < 0 || payload.score > 999_999) {
    throw validationError("supervisorGameScore.score", "must be an integer from 0 through 999999");
  }
}
