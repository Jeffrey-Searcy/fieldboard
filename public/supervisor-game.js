/**
 * Pure mechanics for the small supervisor runner.
 * Rendering and network writes stay in app.js while tests exercise this state machine directly.
 */

export const SUPERVISOR_GAME = Object.freeze({
  width: 320,
  height: 150,
  floorY: 122,
  playerX: 38,
  playerSize: 20,
  gravity: 900,
  jumpVelocity: -390,
  jumpReleaseMultiplier: 0.42,
  minimumJumpHoldSeconds: 0.08,
  initialSpeed: 160,
  pointsPerLevel: 100,
  speedPerLevel: 20,
  maxLevel: 12,
});

const OBSTACLE_DIMENSIONS = Object.freeze({
  normal: Object.freeze({ width: 18, height: 26 }),
  tall: Object.freeze({ width: 20, height: 44 }),
  overhead: Object.freeze({ width: 30, height: 34, y: 61 }),
});

/**
 * Convert a score into the visible difficulty level.
 * @param {number} score Current whole-number score.
 * @returns {number} Level from one through the configured maximum.
 */
export function supervisorGameLevel(score) {
  if (!Number.isFinite(score) || score < 0) throw new Error("Game score must be a non-negative number.");
  return Math.min(1 + Math.floor(score / SUPERVISOR_GAME.pointsPerLevel), SUPERVISOR_GAME.maxLevel);
}

/**
 * Select a fair blocker type for a level from one injected roll.
 * @param {number} level Current difficulty level.
 * @param {number} roll Number from zero through one.
 * @returns {"normal" | "tall" | "overhead"} Selected blocker type.
 */
export function supervisorObstacleType(level, roll) {
  if (!Number.isInteger(level) || level < 1 || level > SUPERVISOR_GAME.maxLevel) {
    throw new Error("Game level must be a whole number from one through twelve.");
  }
  if (!Number.isFinite(roll) || roll < 0 || roll > 1) {
    throw new Error("The game random source must return numbers from zero through one.");
  }
  if (level <= 2) return "normal";
  if (level <= 5) return roll < 0.6 ? "normal" : "tall";
  if (level <= 8) return roll < 0.45 ? "normal" : roll < 0.75 ? "tall" : "overhead";
  return roll < 0.34 ? "normal" : roll < 0.67 ? "tall" : "overhead";
}

/**
 * Convert one injected roll into the reset distance for the current level.
 * @param {number} level Current difficulty level.
 * @param {number} roll Number from zero through one.
 * @returns {number} Pixels beyond the canvas edge.
 */
export function supervisorObstacleGap(level, roll) {
  if (!Number.isInteger(level) || level < 1 || level > SUPERVISOR_GAME.maxLevel) {
    throw new Error("Game level must be a whole number from one through twelve.");
  }
  if (!Number.isFinite(roll) || roll < 0 || roll > 1) {
    throw new Error("The game random source must return numbers from zero through one.");
  }
  const minimum = Math.max(15, 70 - 5 * (level - 1));
  return minimum + roll * 50;
}

/**
 * Apply a selected blocker shape to the mutable game state.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 * @param {"normal" | "tall" | "overhead"} type Blocker type.
 */
function setSupervisorObstacle(state, type) {
  const dimensions = OBSTACLE_DIMENSIONS[type];
  state.obstacleType = type;
  state.obstacleWidth = dimensions.width;
  state.obstacleHeight = dimensions.height;
  state.obstacleY = type === "overhead" ? dimensions.y : SUPERVISOR_GAME.floorY - dimensions.height;
}

/**
 * Create one idle game state.
 * @returns {Record<string, number | string | boolean>} Fresh mutable state.
 */
export function createSupervisorGameState() {
  return {
    phase: "idle",
    playerY: SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize,
    playerVelocity: 0,
    obstacleX: SUPERVISOR_GAME.width + 55,
    obstacleWidth: 18,
    obstacleHeight: 26,
    obstacleY: SUPERVISOR_GAME.floorY - 26,
    obstacleType: "normal",
    speed: SUPERVISOR_GAME.initialSpeed,
    distance: 0,
    score: 0,
    level: 1,
    jumpHeld: false,
    jumpElapsed: 0,
    jumpReleaseRequested: false,
  };
}

/**
 * Reset an existing state and begin a run.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 */
export function startSupervisorGame(state) {
  Object.assign(state, createSupervisorGameState(), { phase: "running" });
}

/**
 * Start when needed and jump only while the player is on the floor.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 * @returns {boolean} True when a jump began.
 */
export function jumpSupervisorGame(state) {
  if (state.phase !== "running") startSupervisorGame(state);
  const groundY = SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize;
  if (state.playerY < groundY - 0.5) return false;
  state.playerVelocity = SUPERVISOR_GAME.jumpVelocity;
  state.jumpHeld = true;
  state.jumpElapsed = 0;
  state.jumpReleaseRequested = false;
  return true;
}

/**
 * End a held jump and cut upward speed to create a short jump.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 * @returns {boolean} True when held ascent was released.
 */
export function releaseSupervisorGameJump(state) {
  if (!state.jumpHeld) return false;
  state.jumpHeld = false;
  if (state.jumpElapsed >= SUPERVISOR_GAME.minimumJumpHoldSeconds) {
    if (state.playerVelocity < 0) state.playerVelocity *= SUPERVISOR_GAME.jumpReleaseMultiplier;
  } else {
    state.jumpReleaseRequested = true;
  }
  return true;
}

/**
 * Report whether the player overlaps the current blocker.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 * @returns {boolean} True on collision.
 */
export function supervisorGameCollision(state) {
  const padding = 3;
  const playerLeft = SUPERVISOR_GAME.playerX + padding;
  const playerRight = SUPERVISOR_GAME.playerX + SUPERVISOR_GAME.playerSize - padding;
  const playerTop = state.playerY + padding;
  const playerBottom = state.playerY + SUPERVISOR_GAME.playerSize - padding;
  const horizontalOverlap = playerRight > state.obstacleX
    && playerLeft < state.obstacleX + state.obstacleWidth;
  if (!horizontalOverlap) return false;
  if (state.obstacleType === "overhead") return state.playerY < SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize - 0.5;
  return playerBottom > state.obstacleY && playerTop < state.obstacleY + state.obstacleHeight;
}

/**
 * Advance one animation step and stop on collision.
 * @param {Record<string, number | string | boolean>} state Mutable game state.
 * @param {number} seconds Elapsed seconds.
 * @param {() => number} [random] Number source from zero through one.
 */
export function advanceSupervisorGame(state, seconds, random = Math.random) {
  if (state.phase !== "running") return;
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("Game time must be a non-negative number.");
  const step = Math.min(seconds, 0.04);
  const groundY = SUPERVISOR_GAME.floorY - SUPERVISOR_GAME.playerSize;

  state.playerVelocity += SUPERVISOR_GAME.gravity * step;
  state.playerY = Math.min(groundY, state.playerY + state.playerVelocity * step);
  state.jumpElapsed += step;
  if (state.jumpReleaseRequested && state.jumpElapsed >= SUPERVISOR_GAME.minimumJumpHoldSeconds) {
    if (state.playerVelocity < 0) state.playerVelocity *= SUPERVISOR_GAME.jumpReleaseMultiplier;
    state.jumpReleaseRequested = false;
  }
  if (state.playerY === groundY && state.playerVelocity >= 0) {
    state.playerVelocity = 0;
    state.jumpHeld = false;
    state.jumpElapsed = 0;
    state.jumpReleaseRequested = false;
  }

  state.obstacleX -= state.speed * step;
  state.distance += state.speed * step;
  state.score = Math.floor(state.distance / 12);
  state.level = supervisorGameLevel(state.score);
  state.speed = SUPERVISOR_GAME.initialSpeed + (state.level - 1) * SUPERVISOR_GAME.speedPerLevel;

  if (state.obstacleX + state.obstacleWidth < 0) {
    const type = supervisorObstacleType(state.level, random());
    const gap = supervisorObstacleGap(state.level, random());
    setSupervisorObstacle(state, type);
    state.obstacleX = SUPERVISOR_GAME.width + gap;
  }

  if (supervisorGameCollision(state)) state.phase = "over";
}
