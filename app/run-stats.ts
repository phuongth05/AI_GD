export type RunMode = "VISUAL_AUDIO" | "AUDIO_FIRST";
export type RunMovementDirection = "north" | "south" | "east" | "west" | "idle";

export interface RunStats {
  startTime: number;
  elapsedTime: number;
  echoCount: number;
  collisionCount: number;
  distanceTravelled: number;
  cellsVisited: Set<string>;
  mode: RunMode;
  directionChangeCount: number;
  recentCellReturnCount: number;
  timeSinceLastMeaningfulMovement: number;
}

export const RECENT_CELL_WINDOW_MS = 15_000;

export function createRunStats(
  startTime: number,
  mode: RunMode,
  initialCellKey = "1,1",
): RunStats {
  return {
    startTime,
    elapsedTime: 0,
    echoCount: 0,
    collisionCount: 0,
    distanceTravelled: 0,
    cellsVisited: new Set([initialCellKey]),
    mode,
    directionChangeCount: 0,
    recentCellReturnCount: 0,
    timeSinceLastMeaningfulMovement: 0,
  };
}

export function updateRunStatsClock(
  stats: RunStats,
  now: number,
  lastMeaningfulMovementAt: number,
): void {
  stats.elapsedTime = Math.max(0, now - stats.startTime);
  stats.timeSinceLastMeaningfulMovement = Math.max(0, now - lastMeaningfulMovementAt);
}

export function shiftRunStatsAfterPause(stats: RunStats, pausedFor: number): void {
  stats.startTime += Math.max(0, pausedFor);
}

export function recordRunDirection(
  stats: RunStats,
  previous: RunMovementDirection,
  next: RunMovementDirection,
  moved: boolean,
): RunMovementDirection {
  if (!moved || next === "idle") return previous;
  if (previous !== "idle" && previous !== next) stats.directionChangeCount += 1;
  return next;
}

export function recordRunCellVisit(
  stats: RunStats,
  recentVisits: Map<string, number>,
  cellKey: string,
  now: number,
): void {
  const previousVisit = recentVisits.get(cellKey);
  if (previousVisit !== undefined && now - previousVisit <= RECENT_CELL_WINDOW_MS) {
    stats.recentCellReturnCount += 1;
  }
  stats.cellsVisited.add(cellKey);
  recentVisits.set(cellKey, now);
  for (const [key, visitedAt] of recentVisits) {
    if (now - visitedAt > RECENT_CELL_WINDOW_MS) recentVisits.delete(key);
  }
}
