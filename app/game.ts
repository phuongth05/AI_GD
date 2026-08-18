import type { RunStats } from "./run-stats";

export const MAZE = [
  "1111111111111111111111111",
  "1000001000000010000000001",
  "1011101011111010111111101",
  "1010001000001010001000001",
  "1010111111101011101011101",
  "1010000000101000101010001",
  "1011111010101110101010111",
  "1000001010100010100010001",
  "1111101010111010111111101",
  "1000101010001010000000101",
  "1010101011101011111110101",
  "1010101000101000000010101",
  "1010111110101111111010101",
  "1010000010100000100010001",
  "1011111010111110101111101",
  "1000000000000010000000001",
  "1111111111111111111111111",
] as const;

export const COLS = MAZE[0].length;
export const ROWS = MAZE.length;
export const SPAWN: Cell = { x: 1, y: 1 };
export const EXIT: Cell = { x: 23, y: 15 };

export type Direction = "north" | "south" | "east" | "west";
export type TriggerReason =
  | "LOOPING"
  | "REPEATED_COLLISIONS"
  | "NO_PROGRESS"
  | "LONG_SILENCE";

export type TriggerSeverity = "low" | "medium" | "high";
export type HintIntent =
  | "direction"
  | "loop_warning"
  | "collision_help"
  | "encouragement";

export interface Cell {
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface MovementSample extends Point {
  time: number;
  direction: Direction | "idle";
  distanceToExit: number;
}

export interface CollisionSample extends Point {
  time: number;
}

export interface Telemetry {
  runStats: RunStats;
  playerPosition: Point;
  movementDirection: Direction | "idle";
  movementHistory: MovementSample[];
  wallCollisions: number;
  collisionHistory: CollisionSample[];
  echoUses: number;
  lastEchoAt: number | null;
  totalDistance: number;
  distanceToExit: number;
  distanceHistory: Array<{ time: number; distance: number }>;
  lastMeaningfulProgressAt: number;
  visitedRegions: Map<string, number>;
}

export interface NavigationContext {
  playerCell: Cell;
  exitCell: Cell;
  pathDistance: number;
  recommendedDirection: Direction | null;
  relativeExitDirection: Direction;
  nearIntersection: boolean;
  inDeadEnd: boolean;
  movingAwayFromRoute: boolean;
  recentLoopDetected: boolean;
  recentCollisionCount: number;
}

export interface AgentTrigger {
  shouldRequest: boolean;
  reason?: TriggerReason;
  severity?: TriggerSeverity;
}

export interface AgentHint {
  hint: string;
  intent: HintIntent;
}

const DIRECTIONS: Array<{ direction: Direction; dx: number; dy: number }> = [
  { direction: "north", dx: 0, dy: -1 },
  { direction: "east", dx: 1, dy: 0 },
  { direction: "south", dx: 0, dy: 1 },
  { direction: "west", dx: -1, dy: 0 },
];

export function isWall(x: number, y: number): boolean {
  return y < 0 || y >= ROWS || x < 0 || x >= COLS || MAZE[y][x] === "1";
}

export function worldToCell(position: Point): Cell {
  return {
    x: Math.max(0, Math.min(COLS - 1, Math.floor(position.x))),
    y: Math.max(0, Math.min(ROWS - 1, Math.floor(position.y))),
  };
}

export function playerBodyEntersCell(
  position: Point,
  radius: number,
  cell: Cell,
): boolean {
  const nearestX = Math.max(cell.x, Math.min(position.x, cell.x + 1));
  const nearestY = Math.max(cell.y, Math.min(position.y, cell.y + 1));
  const dx = position.x - nearestX;
  const dy = position.y - nearestY;
  return dx * dx + dy * dy <= radius * radius;
}

export function hasPlayerEnteredExit(position: Point, radius: number): boolean {
  return playerBodyEntersCell(position, radius, EXIT);
}

export function cellKey(cell: Cell): string {
  return `${cell.x},${cell.y}`;
}

export function shortestPath(start: Cell, end: Cell = EXIT): Cell[] {
  const queue: Cell[] = [start];
  const parents = new Map<string, Cell | null>([[cellKey(start), null]]);

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current.x === end.x && current.y === end.y) break;

    for (const { dx, dy } of DIRECTIONS) {
      const next = { x: current.x + dx, y: current.y + dy };
      const key = cellKey(next);
      if (!isWall(next.x, next.y) && !parents.has(key)) {
        parents.set(key, current);
        queue.push(next);
      }
    }
  }

  if (!parents.has(cellKey(end))) return [];
  const path: Cell[] = [];
  let cursor: Cell | null = end;
  while (cursor) {
    path.push(cursor);
    cursor = parents.get(cellKey(cursor)) ?? null;
  }
  return path.reverse();
}

function directionBetween(from: Cell, to: Cell): Direction | null {
  if (to.y < from.y) return "north";
  if (to.y > from.y) return "south";
  if (to.x > from.x) return "east";
  if (to.x < from.x) return "west";
  return null;
}

export function getNavigationContext(
  position: Point,
  telemetry: Telemetry,
  recentLoopDetected: boolean,
): NavigationContext {
  const playerCell = worldToCell(position);
  const path = shortestPath(playerCell);
  const openNeighbors = DIRECTIONS.filter(
    ({ dx, dy }) => !isWall(playerCell.x + dx, playerCell.y + dy),
  );
  const recentDistances = telemetry.distanceHistory.slice(-8).map((item) => item.distance);
  const movingAwayFromRoute =
    recentDistances.length >= 4 &&
    recentDistances[recentDistances.length - 1] > Math.min(...recentDistances.slice(0, -1));
  const now = performance.now();

  return {
    playerCell,
    exitCell: EXIT,
    pathDistance: Math.max(0, path.length - 1),
    recommendedDirection:
      path.length > 1 ? directionBetween(path[0], path[1]) : null,
    relativeExitDirection:
      Math.abs(EXIT.x - playerCell.x) >= Math.abs(EXIT.y - playerCell.y)
        ? EXIT.x >= playerCell.x
          ? "east"
          : "west"
        : EXIT.y >= playerCell.y
          ? "south"
          : "north",
    nearIntersection: openNeighbors.length >= 3,
    inDeadEnd: openNeighbors.length <= 1,
    movingAwayFromRoute,
    recentLoopDetected,
    recentCollisionCount: telemetry.collisionHistory.filter(
      (collision) => now - collision.time < 8_000,
    ).length,
  };
}

export function detectLoop(telemetry: Telemetry, now: number): boolean {
  const recent = telemetry.movementHistory.filter(
    (sample) => now - sample.time < 14_000 && sample.direction !== "idle",
  );
  if (recent.length < 10) return false;
  const travelledAcrossWindow = recent.reduce((distance, sample, index) => {
    if (index === 0) return distance;
    return distance + Math.hypot(sample.x - recent[index - 1].x, sample.y - recent[index - 1].y);
  }, 0);
  const distinctCells = new Set(recent.map((sample) => cellKey(worldToCell(sample)))).size;
  if (travelledAcrossWindow < 2.2 || distinctCells < 3) return false;
  const counts = new Map<string, number>();
  for (const sample of recent) {
    const region = `${Math.floor(sample.x / 3)},${Math.floor(sample.y / 3)}`;
    counts.set(region, (counts.get(region) ?? 0) + 1);
  }
  const uniqueRegions = counts.size;
  const repeatPeak = Math.max(...counts.values());
  return uniqueRegions <= 3 && repeatPeak >= Math.ceil(recent.length * 0.45);
}

export function shouldRequestAgentHint(
  telemetry: Telemetry,
  now: number,
  lastHintAt: number,
  startedAt: number,
): AgentTrigger {
  if (now - lastHintAt < 13_000 || now - startedAt < 10_000) {
    return { shouldRequest: false };
  }

  const loop = detectLoop(telemetry, now);
  if (loop) {
    return { shouldRequest: true, reason: "LOOPING", severity: "high" };
  }

  const recentCollisions = telemetry.collisionHistory.filter(
    (collision) => now - collision.time < 7_000,
  ).length;
  if (recentCollisions >= 4) {
    return {
      shouldRequest: true,
      reason: "REPEATED_COLLISIONS",
      severity: recentCollisions >= 7 ? "high" : "medium",
    };
  }

  const stuckFor = now - telemetry.lastMeaningfulProgressAt;
  if (stuckFor >= 18_000) {
    return {
      shouldRequest: true,
      reason: "NO_PROGRESS",
      severity: stuckFor >= 35_000 ? "high" : "medium",
    };
  }

  if (now - lastHintAt >= 30_000) {
    return { shouldRequest: true, reason: "LONG_SILENCE", severity: "low" };
  }

  return { shouldRequest: false };
}

export function localHint(
  trigger: AgentTrigger,
  navigation: NavigationContext,
  failedHintCount: number,
): AgentHint {
  const direction = navigation.recommendedDirection ?? navigation.relativeExitDirection;
  const strength =
    trigger.severity === "high" || failedHintCount >= 2
      ? 3
      : trigger.severity === "medium" || failedHintCount === 1
        ? 2
        : 1;

  if (trigger.reason === "LOOPING") {
    return {
      hint:
        strength >= 3
          ? `At the next opening, try the ${direction} corridor.`
          : "You may be retracing your steps. Check another branch.",
      intent: "loop_warning",
    };
  }
  if (trigger.reason === "REPEATED_COLLISIONS") {
    return {
      hint: navigation.inDeadEnd
        ? "This passage ends here. Turn back and listen again."
        : `Pause and echo—there may be an opening to the ${direction}.`,
      intent: "collision_help",
    };
  }
  if (trigger.reason === "NO_PROGRESS") {
    return {
      hint:
        strength >= 3
          ? `The next useful passage leads ${direction}.`
          : `Heading ${direction} may bring you back on track.`,
      intent: "direction",
    };
  }
  return {
    hint: navigation.nearIntersection
      ? `There is still unexplored space toward the ${direction}.`
      : "Keep listening. The path opens further ahead.",
    intent: "encouragement",
  };
}
