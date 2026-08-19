#!/usr/bin/env node
/**
 * Gives people and agents a stable command for every common board update.
 * The command talks to the same validated API as the browser and exits non-zero on failure.
 */

/**
 * Print command usage and stop.
 * @param {number} [exitCode] Zero for requested help; two for invalid syntax.
 * @returns {never}
 */
function usage(exitCode = 2) {
  const stream = exitCode === 0 ? process.stdout : process.stderr;
  stream.write(`Usage:
  npm run board -- help
  npm run board -- list
  npm run board -- project-add --title TEXT --outcome TEXT --color orange|blue|green|rose
  npm run board -- add --project ID --title TEXT --outcome TEXT --next TEXT --status today|next --priority P0|P1|P2|P3 [--due YYYY-MM-DD]
  npm run board -- progress --task ID --text TEXT --next TEXT
  npm run board -- block --task ID --reason TEXT --ask TEXT --next TEXT
  npm run board -- move --task ID --status today|next
  npm run board -- reproject --task ID --project ID
  npm run board -- done --task ID
  npm run board -- proof --task ID --label TEXT --url URL
  npm run board -- daily --date YYYY-MM-DD
`);
  process.exit(exitCode);
}

/**
 * Parse strict --name value options after the command.
 * @param {string[]} args Raw argument tokens.
 * @returns {Record<string, string>}
 */
function parseOptions(args) {
  if (args.length % 2 !== 0) usage();
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const token = args[index];
    if (!token.startsWith("--") || token.length === 2) usage();
    const name = token.slice(2);
    if (name in options) throw new Error(`CLI_INPUT_INVALID: --${name} was provided more than once.`);
    options[name] = args[index + 1];
  }
  return options;
}

/**
 * Require exact options so misspellings cannot be ignored.
 * @param {Record<string, string>} options Parsed options.
 * @param {string[]} required Required option names.
 * @param {string[]} [optional] Optional option names.
 */
function validateOptionNames(options, required, optional = []) {
  const accepted = new Set([...required, ...optional]);
  const unknown = Object.keys(options).filter((name) => !accepted.has(name));
  if (unknown.length) throw new Error(`CLI_INPUT_INVALID: unknown option --${unknown[0]}.`);
  const missing = required.filter((name) => typeof options[name] !== "string" || options[name].trim().length === 0);
  if (missing.length) throw new Error(`CLI_INPUT_INVALID: --${missing[0]} is required.`);
}

/**
 * Read and validate the board URL from the environment.
 * @returns {string}
 */
function boardUrl() {
  const raw = process.env.BOARD_URL;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("CLI_CONFIG_ERROR: BOARD_URL is required.");
  }
  const parsed = new URL(raw);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("CLI_CONFIG_ERROR: BOARD_URL must use HTTP or HTTPS.");
  }
  return parsed.toString().replace(/\/$/, "");
}

/**
 * Call the board and preserve its specific API error.
 * @param {string} path API path.
 * @param {RequestInit} options Explicit request settings.
 * @returns {Promise<unknown>}
 */
async function api(path, options) {
  let response;
  try {
    response = await fetch(`${boardUrl()}${path}`, options);
  } catch (error) {
    throw new Error(`CLI_CONNECTION_FAILED: ${error instanceof Error ? error.message : "The board is unreachable."}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`CLI_RESPONSE_INVALID: HTTP ${response.status} did not return JSON.`);
  }
  if (!response.ok) {
    if (typeof payload?.error?.code !== "string" || typeof payload?.error?.message !== "string") {
      throw new Error(`CLI_RESPONSE_INVALID: HTTP ${response.status} did not include a specific error.`);
    }
    throw new Error(`${payload.error.code}: ${payload.error.message}`);
  }
  return payload;
}

/**
 * Send a JSON write request.
 * @param {string} method HTTP method.
 * @param {string} path API path.
 * @param {Record<string, unknown>} body JSON body.
 * @returns {Promise<unknown>}
 */
function write(method, path, body) {
  return api(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Print a short human-readable task result.
 * @param {Record<string, unknown>} task Changed task.
 */
function printTask(task) {
  process.stdout.write(`${task.id}\t${task.status}\t${task.title}\n`);
}

/**
 * Print a short human-readable project result.
 * @param {Record<string, unknown>} project Changed project.
 */
function printProject(project) {
  process.stdout.write(`${project.id}\t${project.color}\t${project.title}\n`);
}

/** Execute the selected CLI command. */
async function main() {
  const [command, ...tokens] = process.argv.slice(2);
  if (!command) usage();
  if ((command === "help" || command === "--help") && tokens.length === 0) usage(0);
  const options = parseOptions(tokens);

  if (command === "list") {
    validateOptionNames(options, []);
    const payload = await api("/api/board", { method: "GET" });
    payload.board.tasks
      .filter((task) => task.status !== "done")
      .sort((a, b) => a.priority.localeCompare(b.priority))
      .forEach(printTask);
    return;
  }

  if (command === "project-add") {
    validateOptionNames(options, ["title", "outcome", "color"]);
    const payload = await write("POST", "/api/projects", {
      title: options.title,
      outcome: options.outcome,
      color: options.color,
    });
    printProject(payload.project);
    return;
  }

  if (command === "add") {
    validateOptionNames(options, ["project", "title", "outcome", "next", "status", "priority"], ["due"]);
    const payload = await write("POST", "/api/tasks", {
      projectId: options.project,
      title: options.title,
      outcome: options.outcome,
      nextAction: options.next,
      status: options.status,
      priority: options.priority,
      dueDate: "due" in options ? options.due : null,
    });
    printTask(payload.task);
    return;
  }

  if (command === "progress") {
    validateOptionNames(options, ["task", "text", "next"]);
    const payload = await write("POST", `/api/tasks/${encodeURIComponent(options.task)}/updates`, {
      text: options.text,
      nextAction: options.next,
    });
    printTask(payload.task);
    return;
  }

  if (command === "block") {
    validateOptionNames(options, ["task", "reason", "ask", "next"]);
    const payload = await write("PATCH", `/api/tasks/${encodeURIComponent(options.task)}`, {
      status: "blocked",
      nextAction: options.next,
      blocker: { reason: options.reason, ask: options.ask },
    });
    printTask(payload.task);
    return;
  }

  if (command === "move") {
    validateOptionNames(options, ["task", "status"]);
    if (!["today", "next"].includes(options.status)) {
      throw new Error("CLI_INPUT_INVALID: --status must be today or next for move.");
    }
    const payload = await write("PATCH", `/api/tasks/${encodeURIComponent(options.task)}`, { status: options.status });
    printTask(payload.task);
    return;
  }

  if (command === "reproject") {
    validateOptionNames(options, ["task", "project"]);
    const payload = await write("PATCH", `/api/tasks/${encodeURIComponent(options.task)}`, { projectId: options.project });
    printTask(payload.task);
    return;
  }

  if (command === "done") {
    validateOptionNames(options, ["task"]);
    const payload = await write("PATCH", `/api/tasks/${encodeURIComponent(options.task)}`, { status: "done" });
    printTask(payload.task);
    return;
  }

  if (command === "proof") {
    validateOptionNames(options, ["task", "label", "url"]);
    const payload = await write("POST", `/api/tasks/${encodeURIComponent(options.task)}/proof`, {
      label: options.label,
      url: options.url,
    });
    printTask(payload.task);
    return;
  }

  if (command === "daily") {
    validateOptionNames(options, ["date"]);
    const payload = await api(`/api/daily-update?date=${encodeURIComponent(options.date)}`, { method: "GET" });
    process.stdout.write(`${payload.update.text}\n`);
    return;
  }

  throw new Error(`CLI_INPUT_INVALID: unknown command ${command}.`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "CLI_FAILED: The command failed."}\n`);
  process.exitCode = 1;
});
