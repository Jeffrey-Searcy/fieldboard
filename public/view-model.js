/**
 * Pure view rules for calendar totals, project visibility, and completed work.
 * Keeping these rules outside the browser renderer makes time-zone boundaries testable.
 */

/**
 * Convert one timestamp to a YYYY-MM-DD key in a named time zone.
 * @param {string | Date} timestamp ISO timestamp or Date.
 * @param {string} timeZone IANA time-zone name.
 * @returns {string} Calendar date key.
 */
export function dateKeyInTimeZone(timestamp, timeZone) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid timestamp: ${timestamp}`);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  if (!values.year || !values.month || !values.day) throw new Error(`Could not format a date in ${timeZone}.`);
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Return the Monday date key for the calendar week containing now.
 * @param {string | Date} now Current instant.
 * @param {string} timeZone IANA time-zone name.
 * @returns {string} Monday as YYYY-MM-DD.
 */
export function calendarWeekStartKey(now, timeZone) {
  const todayKey = dateKeyInTimeZone(now, timeZone);
  const [year, month, day] = todayKey.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  const daysSinceMonday = (calendarDate.getUTCDay() + 6) % 7;
  calendarDate.setUTCDate(calendarDate.getUTCDate() - daysSinceMonday);
  return calendarDate.toISOString().slice(0, 10);
}

/**
 * Report whether an event happened from local Monday through the given instant.
 * @param {string} timestamp Event timestamp.
 * @param {string | Date} now Current instant.
 * @param {string} timeZone IANA time-zone name.
 * @returns {boolean} True when the event is inside the current calendar week.
 */
function isInCurrentCalendarWeek(timestamp, now, timeZone) {
  const eventTime = new Date(timestamp).getTime();
  const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (Number.isNaN(eventTime) || Number.isNaN(nowTime)) throw new Error("Calendar-week totals require valid timestamps.");
  const eventKey = dateKeyInTimeZone(timestamp, timeZone);
  return eventTime <= nowTime && eventKey >= calendarWeekStartKey(now, timeZone);
}

/**
 * Count completed tasks and material updates in the current Monday-based week.
 * @param {Array<Record<string, unknown>>} tasks Board tasks.
 * @param {Array<Record<string, unknown>>} activity Board activity entries.
 * @param {string | Date} now Current instant.
 * @param {string} timeZone IANA time-zone name.
 * @returns {{done: number, progress: number}}
 */
export function calendarWeekMetrics(tasks, activity, now, timeZone) {
  const done = tasks.filter((task) => typeof task.completedAt === "string"
    && isInCurrentCalendarWeek(task.completedAt, now, timeZone)).length;
  const progress = activity.filter((entry) => ["progress", "proof"].includes(entry.type)
    && typeof entry.createdAt === "string"
    && isInCurrentCalendarWeek(entry.createdAt, now, timeZone)).length;
  return { done, progress };
}

/**
 * Return all tasks completed today, newest first.
 * @param {Array<Record<string, unknown>>} tasks Board tasks.
 * @param {string | Date} now Current instant.
 * @param {string} timeZone IANA time-zone name.
 * @returns {Array<Record<string, unknown>>} Today's completed tasks.
 */
export function completedToday(tasks, now, timeZone) {
  const todayKey = dateKeyInTimeZone(now, timeZone);
  const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (Number.isNaN(nowTime)) throw new Error("Recent completions require a valid current timestamp.");
  return tasks
    .filter((task) => task.status === "done"
      && typeof task.completedAt === "string"
      && new Date(task.completedAt).getTime() <= nowTime
      && dateKeyInTimeZone(task.completedAt, timeZone) === todayKey)
    .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());
}

/**
 * Return project IDs that still contain unfinished work.
 * @param {Array<Record<string, unknown>>} tasks Board tasks.
 * @returns {Set<string>} Active project IDs.
 */
export function activeProjectIds(tasks) {
  return new Set(tasks.filter((task) => task.status !== "done").map((task) => task.projectId));
}

/**
 * Search completed work and optionally limit it to one project.
 * @param {Array<Record<string, unknown>>} tasks Board tasks.
 * @param {Array<Record<string, unknown>>} projects Board projects.
 * @param {string} query Search text.
 * @param {string} projectId Project ID or "all".
 * @returns {Array<Record<string, unknown>>} Matching completed tasks, newest first.
 */
export function filterCompletedTasks(tasks, projects, query, projectId) {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const normalizedQuery = query.trim().toLocaleLowerCase("en-US");
  return tasks
    .filter((task) => {
      if (task.status !== "done" || typeof task.completedAt !== "string") return false;
      if (projectId !== "all" && task.projectId !== projectId) return false;
      const project = projectById.get(task.projectId);
      if (!project) throw new Error(`Project ${task.projectId} is missing for task ${task.id}.`);
      const searchable = [
        task.title,
        task.outcome,
        task.nextAction,
        project.title,
        ...task.updates.map((update) => update.text),
        ...task.proof.map((item) => item.label),
      ].join(" ").toLocaleLowerCase("en-US");
      return normalizedQuery.length === 0 || searchable.includes(normalizedQuery);
    })
    .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());
}

/**
 * Group already-sorted completed tasks by month and day in the board time zone.
 * @param {Array<Record<string, unknown>>} tasks Completed tasks, newest first.
 * @param {string} timeZone IANA time-zone name.
 * @returns {Array<{monthKey: string, monthLabel: string, days: Array<{dateKey: string, dateLabel: string, tasks: Array<Record<string, unknown>>}>}>}
 */
export function groupCompletedTasks(tasks, timeZone) {
  const months = new Map();
  for (const task of tasks) {
    if (typeof task.completedAt !== "string") throw new Error(`Completed task ${task.id} is missing completedAt.`);
    const dateKey = dateKeyInTimeZone(task.completedAt, timeZone);
    const monthKey = dateKey.slice(0, 7);
    if (!months.has(monthKey)) {
      months.set(monthKey, {
        monthKey,
        monthLabel: new Intl.DateTimeFormat("en-US", { timeZone, month: "long", year: "numeric" }).format(new Date(task.completedAt)),
        days: new Map(),
      });
    }
    const month = months.get(monthKey);
    if (!month.days.has(dateKey)) {
      month.days.set(dateKey, {
        dateKey,
        dateLabel: new Intl.DateTimeFormat("en-US", {
          timeZone,
          weekday: "long",
          month: "short",
          day: "numeric",
        }).format(new Date(task.completedAt)),
        tasks: [],
      });
    }
    month.days.get(dateKey).tasks.push(task);
  }
  return [...months.values()].map((month) => ({ ...month, days: [...month.days.values()] }));
}
