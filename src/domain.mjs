/**
 * Implements board changes and the human-readable daily update.
 * The domain layer has no HTTP or filesystem knowledge.
 */

import { randomUUID } from "node:crypto";
import { BoardError } from "./errors.mjs";
import {
  validateCreateProject,
  validateCreateSupervisorGameScore,
  validateCreateSupervisorNote,
  validateCreateTask,
  validateProgress,
  validateProofInput,
  validateTaskPatch,
} from "./schema.mjs";

const RETAINED_GAME_SCORES = 25;

/**
 * Find a task or fail with a stable error.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} taskId Task identifier.
 * @returns {Record<string, unknown>}
 */
function requireTask(board, taskId) {
  const task = board.tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw new BoardError("TASK_NOT_FOUND", 404, `Task ${taskId} was not found.`);
  return task;
}

/**
 * Add a task activity event and cap retained history.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} taskId Task identifier.
 * @param {string} type Event type.
 * @param {string} message Human-readable event.
 * @param {string} now ISO timestamp.
 */
function addActivity(board, taskId, type, message, now) {
  board.activity.unshift({ id: `activity_${randomUUID()}`, taskId, type, message, createdAt: now });
  board.activity = board.activity.slice(0, 500);
}

/**
 * Create a project.
 * @param {Record<string, unknown>} board Current board document.
 * @param {unknown} payload Project fields.
 * @param {string} now ISO timestamp.
 * @returns {Record<string, unknown>}
 */
export function createProject(board, payload, now) {
  validateCreateProject(payload);
  const project = { id: `project_${randomUUID()}`, ...payload, createdAt: now };
  board.projects.push(project);
  return project;
}

/**
 * Add an unverified supervisor note and retain a bounded newest-first list.
 * @param {Record<string, unknown>} board Current board document.
 * @param {unknown} payload Note fields supplied by a viewer.
 * @param {string} now ISO timestamp owned by the server.
 * @returns {Record<string, unknown>}
 */
export function addSupervisorNote(board, payload, now) {
  validateCreateSupervisorNote(payload);
  if (payload.taskId !== null && !board.tasks.some((task) => task.id === payload.taskId)) {
    throw new BoardError("TASK_NOT_FOUND", 404, `Task ${payload.taskId} was not found.`);
  }
  const note = {
    id: `note_${randomUUID()}`,
    author: payload.author.trim(),
    comment: payload.comment.trim(),
    taskId: payload.taskId,
    identityStatus: "unverified",
    createdAt: now,
  };
  board.supervisorNotes.unshift(note);
  board.supervisorNotes = board.supervisorNotes.slice(0, 100);
  return note;
}

/**
 * Add an unverified supervisor game result and retain only the best bounded records.
 * @param {Record<string, unknown>} board Current board document.
 * @param {unknown} payload Name and integer score supplied by a viewer.
 * @param {string} now ISO timestamp owned by the server.
 * @returns {Record<string, unknown>} Submitted score record.
 */
export function addSupervisorGameScore(board, payload, now) {
  validateCreateSupervisorGameScore(payload);
  const score = {
    id: `game_score_${randomUUID()}`,
    name: payload.name.trim(),
    score: payload.score,
    identityStatus: "unverified",
    createdAt: now,
  };
  board.supervisorGameScores.push(score);
  board.supervisorGameScores.sort((a, b) => b.score - a.score || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  board.supervisorGameScores = board.supervisorGameScores.slice(0, RETAINED_GAME_SCORES);
  return score;
}

/**
 * Create a task in Today or Next.
 * @param {Record<string, unknown>} board Current board document.
 * @param {unknown} payload Task fields.
 * @param {string} now ISO timestamp.
 * @returns {Record<string, unknown>}
 */
export function createTask(board, payload, now) {
  validateCreateTask(payload);
  if (!board.projects.some((project) => project.id === payload.projectId)) {
    throw new BoardError("PROJECT_NOT_FOUND", 404, `Project ${payload.projectId} was not found.`);
  }
  const task = {
    id: `task_${randomUUID()}`,
    ...payload,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    blockedAt: null,
    blocker: null,
    proof: [],
    updates: [],
  };
  board.tasks.push(task);
  addActivity(board, task.id, "created", `Started: ${task.title}`, now);
  return task;
}

/**
 * Patch task fields and enforce state transitions.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} taskId Task identifier.
 * @param {unknown} payload Changed fields.
 * @param {string} now ISO timestamp.
 * @returns {Record<string, unknown>}
 */
export function patchTask(board, taskId, payload, now) {
  validateTaskPatch(payload);
  const task = requireTask(board, taskId);
  const previousStatus = task.status;
  const previousProjectId = task.projectId;
  if ("projectId" in payload && !board.projects.some((project) => project.id === payload.projectId)) {
    throw new BoardError("PROJECT_NOT_FOUND", 404, `Project ${payload.projectId} was not found.`);
  }
  Object.assign(task, payload, { updatedAt: now });

  if (payload.status === "blocked") {
    task.blockedAt = now;
    task.completedAt = null;
  } else if ("status" in payload) {
    task.blocker = null;
    task.blockedAt = null;
    task.completedAt = payload.status === "done" ? now : null;
  }

  if (payload.status && payload.status !== previousStatus) {
    const message = payload.status === "blocked"
      ? `Blocked: ${payload.blocker.reason} Help needed: ${payload.blocker.ask}`
      : `Moved from ${previousStatus} to ${payload.status}.`;
    addActivity(board, task.id, payload.status === "done" ? "completed" : "status", message, now);
  } else if (payload.projectId && payload.projectId !== previousProjectId) {
    const previousProject = board.projects.find((project) => project.id === previousProjectId);
    const nextProject = board.projects.find((project) => project.id === payload.projectId);
    addActivity(board, task.id, "edited", `Moved from ${previousProject.title} to ${nextProject.title}.`, now);
  } else {
    addActivity(board, task.id, "edited", `Updated task details: ${task.title}`, now);
  }
  return task;
}

/**
 * Append a progress note and optionally replace the next action.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} taskId Task identifier.
 * @param {unknown} payload Progress fields.
 * @param {string} now ISO timestamp.
 * @returns {Record<string, unknown>}
 */
export function addProgress(board, taskId, payload, now) {
  validateProgress(payload);
  const task = requireTask(board, taskId);
  const update = { id: `update_${randomUUID()}`, text: payload.text, createdAt: now };
  task.updates.unshift(update);
  if (payload.nextAction) task.nextAction = payload.nextAction;
  task.updatedAt = now;
  addActivity(board, task.id, "progress", payload.text, now);
  return task;
}

/**
 * Attach a proof link to a task.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} taskId Task identifier.
 * @param {unknown} payload Proof fields.
 * @param {string} now ISO timestamp.
 * @returns {Record<string, unknown>}
 */
export function addProof(board, taskId, payload, now) {
  validateProofInput(payload);
  const task = requireTask(board, taskId);
  const proof = { id: `proof_${randomUUID()}`, ...payload, addedAt: now };
  task.proof.unshift(proof);
  task.updatedAt = now;
  addActivity(board, task.id, "proof", `Added proof: ${proof.label}`, now);
  return task;
}

/**
 * Convert a timestamp to the profile's calendar day.
 * @param {string} timestamp ISO timestamp.
 * @param {string} timeZone IANA time zone.
 * @returns {string} YYYY-MM-DD date.
 */
export function dayInTimeZone(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Generate a short daily report from activity recorded on one calendar day.
 * @param {Record<string, unknown>} board Current board document.
 * @param {string} date YYYY-MM-DD date.
 * @returns {{date: string, text: string, completed: number, progress: number, blockers: number}}
 */
export function buildDailyUpdate(board, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new BoardError("VALIDATION_ERROR", 400, "date must use YYYY-MM-DD.", { field: "date" });
  }
  const entries = board.activity.filter((entry) => dayInTimeZone(entry.createdAt, board.profile.timeZone) === date);
  const completedTasks = board.tasks.filter((task) => task.completedAt && dayInTimeZone(task.completedAt, board.profile.timeZone) === date);
  const blockedTasks = board.tasks.filter((task) => task.status === "blocked");
  const progressEntries = entries.filter((entry) => ["progress", "proof", "created", "edited"].includes(entry.type));
  const active = board.tasks.filter((task) => task.status === "today").sort((a, b) => a.priority.localeCompare(b.priority));

  const lines = [`Daily update — ${date}`, ""];
  lines.push("Completed");
  lines.push(...(completedTasks.length ? completedTasks.map((task) => `- ${task.title}`) : ["- Nothing marked complete yet."]));
  lines.push("", "Progress");
  lines.push(...(progressEntries.length ? progressEntries.slice(0, 8).map((entry) => `- ${entry.message}`) : ["- No progress recorded yet."]));
  lines.push("", "Blocked / help needed");
  lines.push(...(blockedTasks.length
    ? blockedTasks.map((task) => `- ${task.title}: ${task.blocker.reason} Ask: ${task.blocker.ask}`)
    : ["- No blockers."]));
  lines.push("", "Next");
  lines.push(...(active.length ? active.slice(0, 5).map((task) => `- ${task.title}: ${task.nextAction}`) : ["- Choose the next priority."]));

  return {
    date,
    text: lines.join("\n"),
    completed: completedTasks.length,
    progress: progressEntries.length,
    blockers: blockedTasks.length,
  };
}
