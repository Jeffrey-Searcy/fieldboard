/**
 * Drives the Fieldboard browser experience against the local board API.
 * Every write reports success or a specific API failure through an accessible status message.
 */

import {
  activeProjectIds,
  calendarWeekMetrics,
  completedToday,
  filterCompletedTasks,
  groupCompletedTasks,
} from "./view-model.js";
import {
  SUPERVISOR_GAME,
  advanceSupervisorGame,
  createSupervisorGameState,
  jumpSupervisorGame,
  releaseSupervisorGameJump,
} from "./supervisor-game.js";

const state = {
  board: null,
  projectFilter: "all",
  archiveProjectFilter: "all",
  archiveQuery: "",
  dailyText: "",
  liveRefreshPending: false,
  liveRefreshTimer: null,
  liveDisconnected: false,
  serverId: null,
  supervisorGame: createSupervisorGameState(),
  gameAnimationFrame: null,
  gameLastFrameAt: null,
};

const elements = Object.fromEntries([
  "todayLabel", "applicationUpdateButton", "dailyUpdateButton", "addProjectButton", "addTaskButton", "weekDone", "weekProgress",
  "blockedCount", "projectFilters", "todayTasks", "nextTasks",
  "blockedTasks", "doneTasks", "todayCount", "nextCount", "blockedLaneCount", "doneCount",
  "archiveTotal", "openArchiveButton", "archiveDialog", "archiveSearch", "archiveProject",
  "archiveResultCount", "archiveGroups", "projectsDialog", "projectDirectory",
  "supervisorNotes", "supervisorNoteCount", "addSupervisorNoteButton", "supervisorNoteDialog",
  "supervisorNoteForm", "supervisorNoteTask",
  "supervisorGamePanel", "gameCanvas", "gameScore", "gameLevel", "gameStatus", "gameStartButton",
  "gameScoreForm", "gameFinalScore", "gamePlayerName", "gameLeaderboard",
  "taskProject", "addTaskDialog", "addTaskForm", "addProjectDialog", "addProjectForm",
  "changeProjectDialog", "changeProjectForm", "changeProjectSelect", "progressDialog",
  "progressForm", "blockDialog", "blockForm", "proofDialog", "proofForm", "dailyDialog",
  "dailyCopy", "copyDailyButton", "toast",
].map((id) => [id, document.getElementById(id)]));

/**
 * Escape dynamic text before inserting a composed HTML fragment.
 * @param {unknown} value Dynamic value.
 * @returns {string} HTML-safe text.
 */
function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/**
 * Call the board API and raise its specific failure message.
 * @param {string} path API path.
 * @param {RequestInit} options Explicit fetch settings.
 * @returns {Promise<unknown>}
 */
async function api(path, options) {
  const response = await fetch(path, options);
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The board returned HTTP ${response.status} without a JSON response.`);
  }
  if (!response.ok) {
    const code = payload?.error?.code;
    const message = payload?.error?.message;
    if (typeof code !== "string" || typeof message !== "string") {
      throw new Error(`The board returned HTTP ${response.status} without a specific error.`);
    }
    throw new Error(`${code}: ${message}`);
  }
  return payload;
}

/**
 * Format an ISO timestamp as a compact local label.
 * @param {string} timestamp ISO timestamp.
 * @returns {string}
 */
function formatTime(timestamp) {
  if (!state.board) throw new Error("The board must load before timestamps can be formatted.");
  return new Intl.DateTimeFormat("en-US", {
    timeZone: state.board.profile.timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

/**
 * Format an ISO timestamp as a clock time in the board profile time zone.
 * @param {string} timestamp ISO timestamp.
 * @returns {string} Local clock label.
 */
function formatClock(timestamp) {
  if (!state.board) throw new Error("The board must load before timestamps can be formatted.");
  return new Intl.DateTimeFormat("en-US", {
    timeZone: state.board.profile.timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

/**
 * Return the current date in the board profile time zone.
 * @returns {string} YYYY-MM-DD.
 */
function currentBoardDate() {
  if (!state.board) throw new Error("The board must load before the current date can be calculated.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: state.board.profile.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Show an accessible success or error message.
 * @param {string} message Message to show.
 * @param {boolean} isError Whether the message reports failure.
 */
function showToast(message, isError) {
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", isError);
  elements.toast.classList.add("visible");
  window.setTimeout(() => elements.toast.classList.remove("visible"), 4200);
}

/**
 * Return a project for a task and fail if referential integrity is broken.
 * @param {Record<string, unknown>} task Board task.
 * @returns {Record<string, unknown>}
 */
function projectFor(task) {
  const project = state.board.projects.find((candidate) => candidate.id === task.projectId);
  if (!project) throw new Error(`Project ${task.projectId} is missing for task ${task.id}.`);
  return project;
}

/**
 * Build an accessible task card.
 * @param {Record<string, unknown>} task Board task.
 * @returns {string} Sanitized HTML fragment.
 */
function taskCard(task) {
  const project = projectFor(task);
  const latest = task.updates[0];
  const timestampLabel = task.status === "done" && task.completedAt ? `Done ${formatTime(task.completedAt)}` : `Updated ${formatTime(task.updatedAt)}`;
  const blocker = task.blocker
    ? `<div class="blocker-box"><p><strong>Blocked:</strong> ${escapeHtml(task.blocker.reason)}</p><p><strong>Help needed:</strong> ${escapeHtml(task.blocker.ask)}</p></div>`
    : "";
  const proof = task.proof.length
    ? `<div class="proof-row" aria-label="Proof links">${task.proof.slice(0, 3).map((item) => `<a class="proof-link" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.label)} ↗</a>`).join("")}</div>`
    : "";
  const detail = `<details class="task-detail"><summary>View details</summary><div class="task-detail-body">
    <p><strong>Outcome:</strong> ${escapeHtml(task.outcome)}</p>
    ${latest ? `<p><strong>Latest update:</strong> ${escapeHtml(latest.text)}</p>` : ""}
    <p><strong>Next action:</strong> ${escapeHtml(task.nextAction)}</p>
    ${proof}
  </div></details>`;
  const alternateStatus = task.status === "today" ? "next" : "today";
  const moveLabel = task.status === "today" ? "Move to Next" : task.status === "blocked" ? "Clear blocker to Today" : task.status === "done" ? "Reopen in Today" : "Move to Today";
  const doneAction = task.status === "done" ? "" : `<button class="mini-button" type="button" data-action="done" data-task-id="${escapeHtml(task.id)}">Mark done</button>`;
  const blockAction = task.status === "done" ? "" : `<button class="mini-button mini-button-danger" type="button" data-action="block" data-task-id="${escapeHtml(task.id)}">Report blocker</button>`;
  const updateAction = task.status === "done" ? "" : `<button class="mini-button mini-button-primary" type="button" data-action="progress" data-task-id="${escapeHtml(task.id)}">Add update</button>`;
  const statusIcon = task.status === "done" ? "✓" : task.status === "blocked" ? "!" : "•";

  return `<article class="task-card status-${escapeHtml(task.status)}">
    <span class="status-icon" aria-label="${escapeHtml(task.status)}">${statusIcon}</span>
    <div class="task-content">
      <div class="task-card-header">
        <div>
          <div class="card-meta"><span class="project-dot project-dot-${escapeHtml(project.color)}" aria-hidden="true"></span><span class="project-name">${escapeHtml(project.title)}</span><span class="priority-badge" data-priority="${escapeHtml(task.priority)}">${escapeHtml(task.priority)}</span></div>
          <h3>${escapeHtml(task.title)}</h3>
        </div>
        <span class="task-datetime">${escapeHtml(timestampLabel)}</span>
      </div>
      <p class="task-outcome">${escapeHtml(task.outcome)}</p>
      ${latest && task.status !== "done" ? `<p class="task-latest"><span class="task-latest-label">Latest</span><span class="task-latest-text">${escapeHtml(latest.text)}</span></p>` : ""}
      ${blocker}${detail}
    </div>
    <div class="task-actions" aria-label="Actions for ${escapeHtml(task.title)}">
      ${updateAction}
      <details class="task-more">
        <summary>More actions for ${escapeHtml(task.title)}</summary>
        <div class="task-more-menu">
          <button class="mini-button" type="button" data-action="proof" data-task-id="${escapeHtml(task.id)}">Attach proof</button>
          <button class="mini-button" type="button" data-action="change-project" data-task-id="${escapeHtml(task.id)}">Change project</button>
          ${doneAction}
          ${blockAction}
          <button class="mini-button" type="button" data-action="move" data-status="${alternateStatus}" data-task-id="${escapeHtml(task.id)}">${moveLabel}</button>
        </div>
      </details>
    </div>
  </article>`;
}

/**
 * Render one board lane and its count.
 * @param {string} status Lane status.
 * @param {HTMLElement} container Lane task container.
 * @param {HTMLElement} countElement Lane count label.
 */
function renderLane(status, container, countElement) {
  const tasks = state.board.tasks
    .filter((task) => task.status === status && (state.projectFilter === "all" || task.projectId === state.projectFilter))
    .sort((a, b) => a.priority.localeCompare(b.priority) || new Date(b.updatedAt) - new Date(a.updatedAt));
  countElement.textContent = String(tasks.length);
  const emptyMessages = {
    today: "No active work is listed.",
    next: "No planned work is waiting.",
    blocked: "Nothing needs attention.",
    done: "No completed work is listed yet.",
  };
  container.innerHTML = tasks.length ? tasks.map(taskCard).join("") : `<p class="empty-state">${emptyMessages[status]}</p>`;
}

/** Render newest supervisor feedback with clear identity and task context. */
function renderSupervisorNotes() {
  elements.supervisorNoteCount.textContent = String(state.board.supervisorNotes.length);
  elements.supervisorNotes.innerHTML = state.board.supervisorNotes.length
    ? state.board.supervisorNotes.map((note) => {
      const task = note.taskId ? state.board.tasks.find((candidate) => candidate.id === note.taskId) : null;
      if (note.taskId && !task) throw new Error(`Task ${note.taskId} is missing for supervisor note ${note.id}.`);
      const related = task
        ? `<p class="note-related"><span>Related work</span>${escapeHtml(task.title)}</p>`
        : `<p class="note-related"><span>Related work</span>Whole board</p>`;
      return `<article class="supervisor-note">
        <header><div><strong>${escapeHtml(note.author)}</strong><span class="identity-badge">Unverified</span></div><time datetime="${escapeHtml(note.createdAt)}">${escapeHtml(formatTime(note.createdAt))}</time></header>
        <p class="note-comment">${escapeHtml(note.comment)}</p>
        ${related}
      </article>`;
    }).join("")
    : `<p class="empty-state note-empty-state">No supervisor notes yet.</p>`;
}

/** Render the shared top-five supervisor game scores. */
function renderSupervisorGameLeaderboard() {
  const leaders = state.board.supervisorGameScores.slice(0, 5);
  elements.gameLeaderboard.innerHTML = leaders.length
    ? leaders.map((entry) => `<li><span>${escapeHtml(entry.name)}</span><span class="leader-score">${entry.score}</span></li>`).join("")
    : `<li class="game-leaderboard-empty">No champion yet.</li>`;
}

/**
 * Render project filter buttons and the task creation project list.
 */
function renderProjects() {
  const unfinishedProjectIds = activeProjectIds(state.board.tasks);
  const activeProjects = state.board.projects.filter((project) => unfinishedProjectIds.has(project.id));
  const activeButtons = [{ id: "all", title: "All work" }, ...activeProjects]
    .map((project) => {
      const dot = project.color ? `<span class="project-dot project-dot-${escapeHtml(project.color)}" aria-hidden="true"></span>` : "";
      return `<button class="filter-button" type="button" data-project-filter="${escapeHtml(project.id)}" aria-pressed="${project.id === state.projectFilter}">${dot}${escapeHtml(project.title)}</button>`;
    })
    .join("");
  const hiddenSelection = state.projectFilter !== "all" && !unfinishedProjectIds.has(state.projectFilter);
  elements.projectFilters.innerHTML = `${activeButtons}<button class="filter-button all-projects-button" id="openProjectsButton" type="button" aria-pressed="${hiddenSelection}">All projects <span>${state.board.projects.length}</span></button>`;
  elements.taskProject.innerHTML = state.board.projects
    .map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.title)}</option>`)
    .join("");
  elements.changeProjectSelect.innerHTML = state.board.projects
    .map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.title)}</option>`)
    .join("");
  const taskOptions = [...state.board.tasks]
    .sort((a, b) => (a.status === "done") - (b.status === "done") || a.title.localeCompare(b.title))
    .map((task) => `<option value="${escapeHtml(task.id)}">${escapeHtml(projectFor(task).title)} — ${escapeHtml(task.title)}</option>`)
    .join("");
  elements.supervisorNoteTask.innerHTML = `<option value="">Whole board</option>${taskOptions}`;
  renderProjectDirectory();
}

/** Render every project with its unfinished and completed task counts. */
function renderProjectDirectory() {
  const rows = state.board.projects.map((project) => {
    const projectTasks = state.board.tasks.filter((task) => task.projectId === project.id);
    const activeCount = projectTasks.filter((task) => task.status !== "done").length;
    const completedCount = projectTasks.filter((task) => task.status === "done").length;
    return { project, activeCount, completedCount };
  }).sort((a, b) => (b.activeCount > 0) - (a.activeCount > 0) || a.project.title.localeCompare(b.project.title));

  const allWork = `<button class="project-directory-row" type="button" data-project-filter="all" aria-pressed="${state.projectFilter === "all"}">
    <span class="project-directory-name">All work</span>
    <span class="project-directory-counts">${state.board.tasks.filter((task) => task.status !== "done").length} unfinished · ${state.board.tasks.filter((task) => task.status === "done").length} completed</span>
  </button>`;
  const projectRows = rows.map(({ project, activeCount, completedCount }) => `<button class="project-directory-row" type="button" data-project-filter="${escapeHtml(project.id)}" aria-pressed="${state.projectFilter === project.id}">
    <span class="project-directory-name"><span class="project-dot project-dot-${escapeHtml(project.color)}" aria-hidden="true"></span>${escapeHtml(project.title)}</span>
    <span class="project-directory-counts">${activeCount} unfinished · ${completedCount} completed</span>
  </button>`).join("");
  elements.projectDirectory.innerHTML = `${allWork}${projectRows}`;
}

/**
 * Render the small work summary.
 */
function renderScores() {
  const metrics = calendarWeekMetrics(state.board.tasks, state.board.activity, new Date(), state.board.profile.timeZone);
  const blockers = state.board.tasks.filter((task) => task.status === "blocked").length;
  elements.weekDone.textContent = String(metrics.done);
  elements.weekProgress.textContent = String(metrics.progress);
  elements.blockedCount.textContent = String(blockers);
}

/** Render only today's five newest completed outcomes in the board rail. */
function renderRecentCompleted() {
  const todaysTasks = completedToday(state.board.tasks, new Date(), state.board.profile.timeZone)
    .filter((task) => state.projectFilter === "all" || task.projectId === state.projectFilter);
  elements.doneCount.textContent = String(todaysTasks.length);
  elements.doneTasks.innerHTML = todaysTasks.length
    ? todaysTasks.slice(0, 5).map(taskCard).join("")
    : `<p class="empty-state">Nothing completed today yet.</p>`;
}

/** Build one compact completed task entry for the searchable archive. */
function archiveTask(task) {
  const project = projectFor(task);
  const latest = task.updates[0];
  const proof = task.proof.length
    ? `<div class="proof-row" aria-label="Proof links">${task.proof.map((item) => `<a class="proof-link" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.label)} ↗</a>`).join("")}</div>`
    : "";
  return `<article class="archive-task">
    <div class="archive-task-heading">
      <div><p class="card-meta"><span class="project-dot project-dot-${escapeHtml(project.color)}" aria-hidden="true"></span><span class="project-name">${escapeHtml(project.title)}</span></p><h4>${escapeHtml(task.title)}</h4></div>
      <time datetime="${escapeHtml(task.completedAt)}">${escapeHtml(formatClock(task.completedAt))}</time>
    </div>
    <p>${escapeHtml(task.outcome)}</p>
    <details class="task-detail"><summary>View record</summary><div class="task-detail-body">
      ${latest ? `<p><strong>Latest update:</strong> ${escapeHtml(latest.text)}</p>` : ""}
      <p><strong>Last next action:</strong> ${escapeHtml(task.nextAction)}</p>
      ${proof}
      <button class="mini-button" type="button" data-action="move" data-status="today" data-task-id="${escapeHtml(task.id)}">Reopen in Today</button>
    </div></details>
  </article>`;
}

/** Render the filtered archive as a month and day timeline. */
function renderArchive() {
  const tasks = filterCompletedTasks(
    state.board.tasks,
    state.board.projects,
    state.archiveQuery,
    state.archiveProjectFilter,
  );
  const groups = groupCompletedTasks(tasks, state.board.profile.timeZone);
  elements.archiveTotal.textContent = String(state.board.tasks.filter((task) => task.status === "done").length);
  elements.archiveResultCount.textContent = `${tasks.length} completed ${tasks.length === 1 ? "item" : "items"}`;
  elements.archiveProject.innerHTML = `<option value="all">All projects</option>${state.board.projects.map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.title)}</option>`).join("")}`;
  elements.archiveProject.value = state.archiveProjectFilter;
  elements.archiveGroups.innerHTML = groups.length ? groups.map((month) => `<section class="archive-month">
    <h3>${escapeHtml(month.monthLabel)}</h3>
    ${month.days.map((day) => `<section class="archive-day"><header><time datetime="${escapeHtml(day.dateKey)}">${escapeHtml(day.dateLabel)}</time><span>${day.tasks.length}</span></header><div>${day.tasks.map(archiveTask).join("")}</div></section>`).join("")}
  </section>`).join("") : `<p class="empty-state archive-empty">No completed work matches this search.</p>`;
}

/** Render every UI region from the validated board response. */
function render() {
  renderProjects();
  renderScores();
  renderSupervisorNotes();
  renderSupervisorGameLeaderboard();
  renderLane("today", elements.todayTasks, elements.todayCount);
  renderLane("next", elements.nextTasks, elements.nextCount);
  renderLane("blocked", elements.blockedTasks, elements.blockedLaneCount);
  renderRecentCompleted();
  renderArchive();
}

/** Load the current board and render it. */
async function refresh() {
  const payload = await api("/api/board", { method: "GET" });
  if (!payload.board) throw new Error("The board response is missing its board document.");
  state.board = payload.board;
  state.liveRefreshPending = false;
  render();
}

/**
 * Report whether a form dialog is open and must keep its current values.
 * @returns {boolean} True when any dialog is open.
 */
function hasOpenDialog() {
  return document.querySelector("dialog[open]") !== null;
}

/** Queue one coalesced board refresh without replacing values in an open form. */
function queueLiveRefresh() {
  if (hasOpenDialog()) {
    state.liveRefreshPending = true;
    return;
  }
  if (state.liveRefreshTimer !== null) return;
  state.liveRefreshTimer = window.setTimeout(() => {
    state.liveRefreshTimer = null;
    safely(refresh);
  }, 80);
}

/**
 * Parse one live event and require the server identity contract.
 * @param {MessageEvent} event SSE message.
 * @returns {{serverId: string}} Valid live event payload.
 */
function liveEventPayload(event) {
  const payload = JSON.parse(event.data);
  if (!payload || typeof payload.serverId !== "string" || payload.serverId.length === 0) {
    throw new Error("The live update stream returned an invalid server identity.");
  }
  return payload;
}

/** Show a persistent reload action when the running application changes. */
function showApplicationUpdate() {
  elements.applicationUpdateButton.hidden = false;
}

/** Connect this page to server-sent board and application update events. */
function connectLiveUpdates() {
  if (!("EventSource" in window)) {
    showToast("LIVE_UPDATES_UNSUPPORTED: This browser does not support the board update stream.", true);
    return;
  }

  const events = new EventSource("/api/events");
  events.addEventListener("ready", (event) => safely(async () => {
    const payload = liveEventPayload(event);
    if (state.serverId === null) {
      state.serverId = payload.serverId;
      return;
    }
    if (state.serverId !== payload.serverId) showApplicationUpdate();
  }));
  events.addEventListener("board-updated", (event) => safely(async () => {
    const payload = liveEventPayload(event);
    if (state.serverId !== payload.serverId) {
      showApplicationUpdate();
      return;
    }
    queueLiveRefresh();
  }));
  events.addEventListener("open", () => {
    if (state.liveDisconnected) showToast("Live updates reconnected.", false);
    state.liveDisconnected = false;
  });
  events.addEventListener("error", () => {
    if (!state.liveDisconnected) showToast("Live updates disconnected. Reconnecting…", true);
    state.liveDisconnected = true;
  });
}

/**
 * Open an action dialog with the selected task.
 * @param {HTMLDialogElement} dialog Dialog to show.
 * @param {HTMLFormElement} form Form that contains taskId.
 * @param {Record<string, unknown>} task Selected task.
 */
function openTaskDialog(dialog, form, task) {
  form.reset();
  form.elements.taskId.value = task.id;
  if (form.elements.nextAction) form.elements.nextAction.value = task.nextAction;
  if (form.elements.projectId) form.elements.projectId.value = task.projectId;
  dialog.showModal();
}

/**
 * Execute one task card action.
 * @param {HTMLButtonElement} button Clicked action control.
 */
async function handleTaskAction(button) {
  const task = state.board.tasks.find((candidate) => candidate.id === button.dataset.taskId);
  if (!task) throw new Error(`Task ${button.dataset.taskId} was not found in the current board.`);
  const action = button.dataset.action;
  if (action === "progress") openTaskDialog(elements.progressDialog, elements.progressForm, task);
  if (action === "block") openTaskDialog(elements.blockDialog, elements.blockForm, task);
  if (action === "proof") openTaskDialog(elements.proofDialog, elements.proofForm, task);
  if (action === "change-project") openTaskDialog(elements.changeProjectDialog, elements.changeProjectForm, task);
  if (action === "done") {
    await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    await refresh();
    showToast(`Done: ${task.title}`, false);
  }
  if (action === "move") {
    await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: button.dataset.status }),
    });
    await refresh();
    showToast(`Moved ${task.title} to ${button.dataset.status}.`, false);
  }
}

/**
 * Convert form data into a plain object.
 * @param {HTMLFormElement} form Submitted form.
 * @returns {Record<string, string>}
 */
function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

/**
 * Submit a write, close its dialog, refresh the board, and report success.
 * @param {HTMLDialogElement} dialog Dialog to close.
 * @param {() => Promise<unknown>} operation API write.
 * @param {string} message Success message.
 */
async function submitDialog(dialog, operation, message) {
  await operation();
  dialog.close();
  await refresh();
  showToast(message, false);
}

/**
 * Show the generated daily update and prepare it for copying.
 */
async function showDailyUpdate() {
  const date = currentBoardDate();
  const payload = await api(`/api/daily-update?date=${encodeURIComponent(date)}`, { method: "GET" });
  if (!payload.update || typeof payload.update.text !== "string") {
    throw new Error("The daily update response is incomplete.");
  }
  state.dailyText = payload.update.text;
  elements.dailyCopy.textContent = state.dailyText;
  elements.dailyDialog.showModal();
}

/**
 * Run an async UI action and surface failures consistently.
 * @param {() => Promise<void>} action Async action.
 */
async function safely(action) {
  try {
    await action();
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The board action failed.", true);
  }
}

/** Draw the current Supervisor Sprint frame on its fixed logical canvas. */
function drawSupervisorGame() {
  const canvas = elements.gameCanvas;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The browser could not create the game canvas.");
  const game = state.supervisorGame;

  context.clearRect(0, 0, SUPERVISOR_GAME.width, SUPERVISOR_GAME.height);
  context.fillStyle = "#0b0c0f";
  context.fillRect(0, 0, SUPERVISOR_GAME.width, SUPERVISOR_GAME.height);
  context.strokeStyle = "rgba(255, 255, 255, 0.035)";
  context.lineWidth = 1;
  for (let x = 20; x < SUPERVISOR_GAME.width; x += 20) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, SUPERVISOR_GAME.floorY);
    context.stroke();
  }

  context.strokeStyle = "rgba(255, 255, 255, 0.18)";
  context.beginPath();
  context.moveTo(0, SUPERVISOR_GAME.floorY + 0.5);
  context.lineTo(SUPERVISOR_GAME.width, SUPERVISOR_GAME.floorY + 0.5);
  context.stroke();

  context.fillStyle = "#5e6ad2";
  context.beginPath();
  context.roundRect(SUPERVISOR_GAME.playerX, game.playerY, SUPERVISOR_GAME.playerSize, SUPERVISOR_GAME.playerSize, 4);
  context.fill();
  context.fillStyle = "#ffffff";
  context.font = "700 7px system-ui";
  context.textAlign = "center";
  context.fillText("BOSS", SUPERVISOR_GAME.playerX + SUPERVISOR_GAME.playerSize / 2, game.playerY + 12.5);

  const obstacleColors = { normal: "#eb5e55", tall: "#f2994a", overhead: "#f2c94c" };
  context.fillStyle = obstacleColors[game.obstacleType];
  context.beginPath();
  context.roundRect(game.obstacleX, game.obstacleY, game.obstacleWidth, game.obstacleHeight, 3);
  context.fill();
  context.fillStyle = "#270b09";
  context.font = "800 12px system-ui";
  context.textAlign = "center";
  context.fillText(game.obstacleType === "overhead" ? "—" : "!", game.obstacleX + game.obstacleWidth / 2, game.obstacleY + game.obstacleHeight / 2 + 4);

  context.fillStyle = "rgba(255, 255, 255, 0.35)";
  context.font = "500 9px ui-monospace";
  context.textAlign = "left";
  context.fillText(game.phase === "over" ? "BLOCKED" : "DODGE THE BLOCKERS", 10, 17);
  elements.gameScore.textContent = String(game.score);
  elements.gameLevel.textContent = String(game.level);
  canvas.dataset.playerY = game.playerY.toFixed(2);
  canvas.dataset.obstacleType = game.obstacleType;
  canvas.dataset.phase = game.phase;
  canvas.dataset.jumpHeld = String(game.jumpHeld);
}

/** Stop the animation timer without changing the current game state. */
function stopSupervisorGameAnimation() {
  if (state.gameAnimationFrame !== null) window.cancelAnimationFrame(state.gameAnimationFrame);
  state.gameAnimationFrame = null;
  state.gameLastFrameAt = null;
}

/** Finish a run and reveal the optional shared-score form. */
function finishSupervisorGame() {
  stopSupervisorGameAnimation();
  elements.gameFinalScore.textContent = String(state.supervisorGame.score);
  elements.gameScoreForm.hidden = false;
  elements.gameStatus.textContent = "Blocked. Post it or run again.";
  elements.gameStartButton.textContent = "Run again";
  drawSupervisorGame();
}

/** Advance and draw one visible game animation frame. */
function supervisorGameFrame(timestamp) {
  state.gameAnimationFrame = null;
  if (state.supervisorGame.phase !== "running" || !elements.supervisorGamePanel.open || document.hidden) {
    state.gameLastFrameAt = null;
    return;
  }
  const seconds = state.gameLastFrameAt === null ? 0 : (timestamp - state.gameLastFrameAt) / 1000;
  state.gameLastFrameAt = timestamp;
  const groundY = SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize;
  const wasAirborne = state.supervisorGame.playerY < groundY;
  advanceSupervisorGame(state.supervisorGame, seconds);
  if (wasAirborne && state.supervisorGame.playerY === groundY) {
    elements.gameStatus.textContent = "Ready: tap, hold, or stay low";
  }
  drawSupervisorGame();
  if (state.supervisorGame.phase === "over") {
    finishSupervisorGame();
    return;
  }
  state.gameAnimationFrame = window.requestAnimationFrame(supervisorGameFrame);
}

/** Start a run or begin one held jump. */
function pressSupervisorGame() {
  const wasRunning = state.supervisorGame.phase === "running";
  const jumped = jumpSupervisorGame(state.supervisorGame);
  if (!wasRunning) {
    elements.gameScoreForm.hidden = true;
    elements.gameStartButton.textContent = "Short jump";
    state.gameLastFrameAt = null;
  }
  if (jumped) elements.gameStatus.textContent = "Holding: high jump";
  drawSupervisorGame();
  if (state.gameAnimationFrame === null) state.gameAnimationFrame = window.requestAnimationFrame(supervisorGameFrame);
}

/** Release ascent early to produce a short jump. */
function releaseSupervisorGame() {
  if (!releaseSupervisorGameJump(state.supervisorGame)) return;
  elements.gameStatus.textContent = "Released: short jump";
  drawSupervisorGame();
}

/** Give the non-held button a complete short-jump action. */
function shortSupervisorGameJump() {
  pressSupervisorGame();
  releaseSupervisorGame();
}

elements.addTaskButton.addEventListener("click", () => elements.addTaskDialog.showModal());
elements.addProjectButton.addEventListener("click", () => elements.addProjectDialog.showModal());
elements.addSupervisorNoteButton.addEventListener("click", () => elements.supervisorNoteDialog.showModal());
elements.openArchiveButton.addEventListener("click", () => elements.archiveDialog.showModal());
elements.applicationUpdateButton.addEventListener("click", () => window.location.reload());
elements.dailyUpdateButton.addEventListener("click", () => safely(showDailyUpdate));
elements.copyDailyButton.addEventListener("click", () => safely(async () => {
  if (state.dailyText.length === 0) throw new Error("Generate the daily update before copying it.");
  await navigator.clipboard.writeText(state.dailyText);
  showToast("Daily update copied.", false);
}));
elements.gameStartButton.addEventListener("click", shortSupervisorGameJump);
elements.gameCanvas.addEventListener("pointerdown", (event) => {
  elements.gameCanvas.focus();
  elements.gameCanvas.setPointerCapture(event.pointerId);
  pressSupervisorGame();
});
elements.gameCanvas.addEventListener("pointerup", releaseSupervisorGame);
elements.gameCanvas.addEventListener("pointercancel", releaseSupervisorGame);

elements.supervisorGamePanel.addEventListener("toggle", () => {
  if (!elements.supervisorGamePanel.open && state.supervisorGame.phase === "running") {
    releaseSupervisorGameJump(state.supervisorGame);
    state.supervisorGame.phase = "paused";
    elements.gameStatus.textContent = "Paused";
    stopSupervisorGameAnimation();
  } else if (elements.supervisorGamePanel.open && state.supervisorGame.phase === "paused") {
    state.supervisorGame.phase = "running";
    elements.gameStatus.textContent = "Ready: tap, hold, or stay low";
    state.gameAnimationFrame = window.requestAnimationFrame(supervisorGameFrame);
  }
  drawSupervisorGame();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    releaseSupervisorGameJump(state.supervisorGame);
    stopSupervisorGameAnimation();
    return;
  }
  if (state.supervisorGame.phase === "running" && elements.supervisorGamePanel.open) {
    state.gameAnimationFrame = window.requestAnimationFrame(supervisorGameFrame);
  }
});

window.addEventListener("pagehide", () => {
  releaseSupervisorGameJump(state.supervisorGame);
  stopSupervisorGameAnimation();
  drawSupervisorGame();
});

document.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || event.repeat || !elements.supervisorGamePanel.open) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, button")) return;
  event.preventDefault();
  pressSupervisorGame();
});

document.addEventListener("keyup", (event) => {
  if (event.code !== "Space") return;
  releaseSupervisorGame();
});

document.addEventListener("click", (event) => {
  const closeButton = event.target.closest("[data-close]");
  if (closeButton) document.getElementById(closeButton.dataset.close).close();
  const filter = event.target.closest("[data-project-filter]");
  if (filter) {
    state.projectFilter = filter.dataset.projectFilter;
    if (elements.projectsDialog.open) elements.projectsDialog.close();
    render();
  }
  const openProjectsButton = event.target.closest("#openProjectsButton");
  if (openProjectsButton) elements.projectsDialog.showModal();
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) safely(() => handleTaskAction(actionButton));
});

elements.archiveSearch.addEventListener("input", () => {
  state.archiveQuery = elements.archiveSearch.value;
  renderArchive();
});

elements.archiveProject.addEventListener("change", () => {
  state.archiveProjectFilter = elements.archiveProject.value;
  renderArchive();
});

document.addEventListener("close", () => {
  if (state.liveRefreshPending && !hasOpenDialog()) queueLiveRefresh();
}, true);

elements.addTaskForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.addTaskForm);
    const payload = { ...values, dueDate: values.dueDate || null };
    await submitDialog(elements.addTaskDialog, () => api("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }), `Added ${values.title}.`);
    elements.addTaskForm.reset();
  });
});

elements.supervisorNoteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.supervisorNoteForm);
    await submitDialog(elements.supervisorNoteDialog, () => api("/api/supervisor-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author: values.author, comment: values.comment, taskId: values.taskId || null }),
    }), "Supervisor note posted.");
    elements.supervisorNoteForm.reset();
  });
});

elements.gameScoreForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const name = elements.gamePlayerName.value;
    const score = state.supervisorGame.score;
    await api("/api/supervisor-game-scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, score }),
    });
    elements.gameScoreForm.hidden = true;
    elements.gameScoreForm.reset();
    await refresh();
    showToast(`Score posted for ${name.trim()}.`, false);
  });
});

elements.addProjectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.addProjectForm);
    const result = await api("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    elements.addProjectDialog.close();
    elements.addProjectForm.reset();
    await refresh();
    state.projectFilter = result.project.id;
    render();
    showToast(`Created ${values.title}.`, false);
  });
});

elements.changeProjectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.changeProjectForm);
    const project = state.board.projects.find((candidate) => candidate.id === values.projectId);
    if (!project) throw new Error(`Project ${values.projectId} was not found in the current board.`);
    await submitDialog(elements.changeProjectDialog, () => api(`/api/tasks/${encodeURIComponent(values.taskId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: values.projectId }),
    }), `Moved task to ${project.title}.`);
  });
});

elements.progressForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.progressForm);
    await submitDialog(elements.progressDialog, () => api(`/api/tasks/${encodeURIComponent(values.taskId)}/updates`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: values.text, nextAction: values.nextAction }),
    }), "Progress recorded.");
  });
});

elements.blockForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.blockForm);
    await submitDialog(elements.blockDialog, () => api(`/api/tasks/${encodeURIComponent(values.taskId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "blocked", nextAction: values.nextAction, blocker: { reason: values.reason, ask: values.ask } }),
    }), "Blocker raised. Ask for help now.");
  });
});

elements.proofForm.addEventListener("submit", (event) => {
  event.preventDefault();
  safely(async () => {
    const values = formValues(elements.proofForm);
    await submitDialog(elements.proofDialog, () => api(`/api/tasks/${encodeURIComponent(values.taskId)}/proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: values.label, url: values.url }),
    }), "Proof attached.");
  });
});

elements.todayLabel.textContent = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
}).format(new Date());

safely(refresh);
connectLiveUpdates();
drawSupervisorGame();
